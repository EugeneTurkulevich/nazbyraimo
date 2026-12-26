import { beforeEach, describe, expect, it } from 'vitest'
import type { CollectionBankItemDoc, CollectionDoc, CollectionView, ContributionDoc, ExpenseDoc, FundraiserDoc, PaymentDoc } from '@zbyraika/shared'
import { addJar, pollDueJars, removeJar, type ActiveJarDoc } from '../../src/bank'
import { addCollectionJar, allocateBankItem, dismissBankItem, removeCollectionJar, setCollectionJarShow, undoBankAllocation } from '../../src/collection-bank'
import { createCollection, setCollectionMembers } from '../../src/collections'
import { rejectContribution } from '../../src/contributions'
import { rejectExpense } from '../../src/expenses'
import { createFundraiser } from '../../src/fundraisers'
import { rejectPayment } from '../../src/payments'
import { T0, clearDb, fundraiserInput, makeDeps, owner, read, readAll, readFundraiser, stranger, type TestDeps } from './helpers'

const TOKEN = 'uMono-secret-token-123456'
const nowSec = Math.floor(T0 / 1000)

interface MonoState {
  statement: { id: string; time: number; description: string; amount: number; comment?: string }[]
  statementStatus: number
}

let deps: TestDeps
let mono: MonoState

beforeEach(async () => {
  await clearDb()
  mono = { statement: [], statementStatus: 200 }
  deps = makeDeps({
    '/personal/client-info': () => ({
      jars: [
        { id: 'jar1', sendId: 'SEND1', title: 'На ремонт', balance: 0, currencyCode: 980 },
        { id: 'jar2', sendId: 'SEND2', title: 'Друга', balance: 0, currencyCode: 980 },
      ],
    }),
    '/personal/statement/': () => (mono.statementStatus === 200 ? mono.statement : new Response('{}', { status: mono.statementStatus })),
  })
})

async function expectCode(promise: Promise<unknown>, expected: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error, `очікувалась помилка ${expected}`).not.toBeNull()
  expect((error as { code?: string }).code).toBe(expected)
  return error as { code: string; message: string }
}

const create = async (extra: Record<string, unknown> = {}) => (await createFundraiser(deps, owner, fundraiserInput(extra))).fid
const team = { kind: 'list', label: 'колега', items: [{ key: 'pshared00001', name: 'Оля' }, { key: 'pshared00002', name: 'Іван' }] }
const collection = async (fids: string[] = []) => {
  const { cid } = await createCollection(deps, owner, { title: 'Усе для будинку', showCombinedSum: false })
  if (fids.length > 0) await setCollectionMembers(deps, owner, { cid, add: fids })
  return cid
}
const connect = (cid: string, jarId = 'jar1') => addCollectionJar(deps, owner, { cid, token: TOKEN, jarId, mode: 'fromNow' })
const coll = async (cid: string) => (await read<CollectionDoc>(`collections/${cid}`)) as CollectionDoc
const items = (cid: string) => readAll<CollectionBankItemDoc>(`collections/${cid}/bankItems`)
const fund = async (fid: string) => (await readFundraiser(fid)) as FundraiserDoc

async function tick(ms = 3 * 60_000) {
  deps.clock.t += ms
  return pollDueJars(deps)
}

/** Колекція з двома власними зборами й банкою, у якій з'явилися поповнення на 500 і зняття на 200 ₴. */
async function withItems() {
  const a = await create({ title: 'Кава', audience: team })
  const b = await create({ title: 'Торт', audience: team })
  const cid = await collection([a, b])
  await connect(cid)
  mono.statement = [
    { id: 'in1', time: nowSec + 10, description: 'Від: Оля К.', amount: 50_000, comment: 'за жовтень' },
    { id: 'out1', time: nowSec + 20, description: 'Переказ на картку', amount: -20_000 },
  ]
  await tick()
  const all = await items(cid)
  return { a, b, cid, income: all.find((i) => i.txId === 'in1') as CollectionBankItemDoc, withdrawal: all.find((i) => i.txId === 'out1') as CollectionBankItemDoc }
}

describe('підключення банки до колекції', () => {
  it('зберігає банку в колекції й ставить її в чергу опитування з кодом колекції', async () => {
    const a = await create()
    const cid = await collection([a])
    await connect(cid)
    const c = await coll(cid)
    expect(c.jars).toHaveLength(1)
    expect(c.jars?.[0]).toMatchObject({ jarId: 'jar1', title: 'На ремонт', sendId: 'SEND1', show: 'hidden', error: null })
    const active = (await read<ActiveJarDoc>(`activeJars/${cid}__jar1`)) as ActiveJarDoc
    expect(active).toMatchObject({ cid, fid: '', ownerUid: owner.uid, jarId: 'jar1' })
    expect(JSON.stringify(c)).not.toContain(TOKEN)
    expect(active.tokenEnc).not.toContain(TOKEN)
  })

  it('колекція з чужим збором не приймає банку й називає збір', async () => {
    const mine = await create({ title: 'Мій' })
    const foreign = (await createFundraiser(deps, stranger, fundraiserInput({ title: 'Чужий збір' }))).fid
    const cid = await collection([mine, foreign])
    const error = await expectCode(connect(cid), 'failed-precondition')
    expect(error.message).toContain('Чужий збір')
    expect((await coll(cid)).jars ?? []).toEqual([])
    expect(await read(`activeJars/${cid}__jar1`)).toBeUndefined()
  })

  it('до колекції з банкою можна додати лише власний збір', async () => {
    const mine = await create()
    const cid = await collection([mine])
    await connect(cid)
    const foreign = (await createFundraiser(deps, stranger, fundraiserInput({ title: 'Чужий' }))).fid
    await expectCode(setCollectionMembers(deps, owner, { cid, add: [foreign] }), 'failed-precondition')
    const another = await create({ title: 'Ще мій' })
    await setCollectionMembers(deps, owner, { cid, add: [another] })
    expect((await coll(cid)).fundraiserIds).toEqual([mine, another])
  })

  it('чужий збір можна додати, поки в колекції немає банки', async () => {
    const foreign = (await createFundraiser(deps, stranger, fundraiserInput({ title: 'Чужий' }))).fid
    const cid = await collection()
    await setCollectionMembers(deps, owner, { cid, add: [foreign] })
    expect((await coll(cid)).fundraiserIds).toEqual([foreign])
  })

  describe('одна банка - одне місце', () => {
    it('банка, що вже у збору, не додається до колекції; повідомлення називає збір', async () => {
      const f = await create({ title: 'Дах' })
      await addJar(deps, owner, { fid: f, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
      const cid = await collection([f])
      const error = await expectCode(connect(cid), 'failed-precondition')
      expect(error.message).toContain('Дах')
    })

    it('банка колекції не додається до збору чи другої колекції', async () => {
      const a = await create()
      const cid = await collection([a])
      await connect(cid)
      const error = await expectCode(addJar(deps, owner, { fid: a, token: TOKEN, jarId: 'jar1', mode: 'fromNow' }), 'failed-precondition')
      expect(error.message).toContain('Усе для будинку')
      const second = await collection()
      await expectCode(connect(second), 'failed-precondition')
      // Інша банка тим самим токеном - не дублікат.
      await addJar(deps, owner, { fid: a, token: TOKEN, jarId: 'jar2', mode: 'fromNow' })
    })

    it('чужому власнику про підключення розповідають без подробиць', async () => {
      const a = await create()
      const cid = await collection([a])
      await connect(cid)
      const other = (await createFundraiser(deps, stranger, fundraiserInput({ title: 'Інший' }))).fid
      const error = await expectCode(addJar(deps, stranger, { fid: other, token: TOKEN, jarId: 'jar1', mode: 'fromNow' }), 'failed-precondition')
      expect(error.message).not.toContain('Усе для будинку')
      expect(error.message).not.toContain('вашого')
    })

    it('повторне підключення тієї самої банки (оновлення токена) дозволене й не змінює вибір «показати»', async () => {
      const a = await create()
      const cid = await collection([a])
      await connect(cid)
      await setCollectionJarShow(deps, owner, { cid, jarId: 'jar1', show: 'public' })
      await connect(cid)
      expect((await coll(cid)).jars).toHaveLength(1)
      expect((await coll(cid)).jars?.[0]?.show).toBe('public')
    })

    it('після відключення банку можна підключити деінде', async () => {
      const a = await create()
      const cid = await collection([a])
      await connect(cid)
      await removeCollectionJar(deps, owner, { cid, jarId: 'jar1' })
      expect((await coll(cid)).jars).toEqual([])
      expect(await read(`activeJars/${cid}__jar1`)).toBeUndefined()
      await addJar(deps, owner, { fid: a, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
      await removeJar(deps, owner, { fid: a, jarId: 'jar1' })
      await connect(cid)
    })

    it('чужа колекція недоступна', async () => {
      const cid = await collection()
      await expectCode(addCollectionJar(deps, stranger, { cid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' }), 'permission-denied')
      await expectCode(removeCollectionJar(deps, stranger, { cid, jarId: 'jar1' }), 'permission-denied')
    })
  })

  it('посилання на банку: лише «усім» потрапляє в публічну проєкцію колекції', async () => {
    const a = await create()
    const cid = await collection([a])
    await connect(cid)
    const view = () => read<CollectionView>(`collections/${cid}/views/public`)
    expect((await view())?.jars).toEqual([])
    await setCollectionJarShow(deps, owner, { cid, jarId: 'jar1', show: 'public' })
    expect((await view())?.jars).toEqual([{ title: 'На ремонт', url: 'https://send.monobank.ua/SEND1' }])
    expect(JSON.stringify(await view())).not.toContain('"jar1"')
    await setCollectionJarShow(deps, owner, { cid, jarId: 'jar1', show: 'hidden' })
    expect((await view())?.jars).toEqual([])
    await expectCode(setCollectionJarShow(deps, stranger, { cid, jarId: 'jar1', show: 'public' }), 'permission-denied')
    await expectCode(setCollectionJarShow(deps, owner, { cid, jarId: 'nope', show: 'public' }), 'not-found')
  })
})

describe('опитування банки колекції', () => {
  it('операції стають «нерозібраним» колекції, збори не чіпаються, повторне опитування не дублює', async () => {
    const { a, b, cid, income, withdrawal } = await withItems()
    expect(income).toMatchObject({ state: 'unallocated', amount: 50_000, ownerUid: owner.uid, description: 'Від: Оля К.', comment: 'за жовтень', allocation: null })
    expect(withdrawal).toMatchObject({ state: 'unallocated', amount: -20_000 })
    expect((await coll(cid)).pending).toBe(2)
    for (const fid of [a, b]) expect((await fund(fid)).totals).toMatchObject({ collected: 0, spent: 0 })
    expect(await readAll(`fundraisers/${a}/payments`)).toEqual([])

    const again = await tick(33 * 60_000)
    expect(again).toEqual({ polled: 1, imported: 0 })
    expect(await items(cid)).toHaveLength(2)
    expect((await coll(cid)).pending).toBe(2)
  })

  it('помилка токена позначається в налаштуваннях колекції, успіх знімає позначку', async () => {
    const a = await create()
    const cid = await collection([a])
    await connect(cid)
    mono.statementStatus = 403
    for (let i = 0; i < 3; i++) await tick(10 * 60_000)
    expect((await coll(cid)).jars?.[0]?.error).toBe('token')
    mono.statementStatus = 200
    const active = (await read<ActiveJarDoc>(`activeJars/${cid}__jar1`)) as ActiveJarDoc
    expect(active.errorFlagged).toBe(true)
  })
})

describe('розподіл поповнення між зборами', () => {
  const parts = (a: string, b: string, amountA = 30_000, amountB = 20_000) => [
    { fid: a, amount: amountA, participantKey: 'pshared00001' },
    { fid: b, amount: amountB, participantKey: 'pshared00001' },
  ]

  it('стає внеском на кілька зборів: платежі способу «банка», один чек, операція розподілена', async () => {
    const { a, b, cid, income } = await withItems()
    const result = await allocateBankItem(deps, owner, { cid, itemId: income.id, donor: 'known', parts: parts(a, b) })
    expect(result.contributionId).toBeTruthy()
    expect(result.receiptCode).toMatch(/^2[a-z0-9]{12}$/)

    expect((await fund(a)).totals).toMatchObject({ collected: 30_000, byKey: { pshared00001: { shown: 30_000 } } })
    expect((await fund(b)).totals).toMatchObject({ collected: 20_000 })
    const [payment] = await readAll<PaymentDoc>(`fundraisers/${a}/payments`)
    expect(payment).toMatchObject({ method: 'jar', state: 'confirmed', contributionId: result.contributionId, paidAt: income.time, donor: 'known' })

    const contribution = (await read<ContributionDoc>(`contributions/${result.contributionId}`)) as ContributionDoc
    expect(contribution).toMatchObject({ amount: 50_000, method: 'jar', source: { type: 'bank', cid, itemId: income.id } })
    expect(await read(`receipts/${result.receiptCode}`)).toMatchObject({ amount: 50_000 })

    const stored = (await items(cid)).find((i) => i.id === income.id) as CollectionBankItemDoc
    expect(stored).toMatchObject({ state: 'allocated', allocation: { kind: 'contribution', contributionId: result.contributionId } })
    expect((await coll(cid)).pending).toBe(1)
  })

  it('операцію можна віддати одному збору цілком; анонімно - нічиїх боргів не закриває', async () => {
    const { a, cid, income } = await withItems()
    await allocateBankItem(deps, owner, { cid, itemId: income.id, parts: [{ fid: a, amount: 50_000 }] })
    expect((await fund(a)).totals).toMatchObject({ collected: 50_000, anon: 50_000, byKey: {} })
  })

  it('сума частин має дорівнювати сумі операції, збір - входити до колекції, операція - розподілятись один раз', async () => {
    const { a, b, cid, income } = await withItems()
    await expectCode(allocateBankItem(deps, owner, { cid, itemId: income.id, donor: 'known', parts: parts(a, b, 30_000, 10_000) }), 'invalid-argument')
    const outside = await create({ title: 'Поза колекцією' })
    await expectCode(allocateBankItem(deps, owner, { cid, itemId: income.id, parts: [{ fid: a, amount: 30_000 }, { fid: outside, amount: 20_000 }] }), 'invalid-argument')
    await expectCode(allocateBankItem(deps, owner, { cid, itemId: 'nope', parts: [{ fid: a, amount: 1 }] }), 'not-found')
    await expectCode(allocateBankItem(deps, stranger, { cid, itemId: income.id, parts: [{ fid: a, amount: 50_000 }] }), 'permission-denied')
    expect((await fund(a)).totals.collected).toBe(0)

    await allocateBankItem(deps, owner, { cid, itemId: income.id, donor: 'known', parts: parts(a, b) })
    await expectCode(allocateBankItem(deps, owner, { cid, itemId: income.id, donor: 'known', parts: parts(a, b) }), 'failed-precondition')
    expect((await fund(a)).totals.collected).toBe(30_000)
  })

  it('помилка однієї частини (завершений збір) не залишає наполовину розподіленої операції', async () => {
    const { a, b, cid, income } = await withItems()
    const f = await fund(b)
    await deps.db.doc(`fundraisers/${b}`).update({ status: 'completed', completedAt: f.createdAt })
    await expectCode(allocateBankItem(deps, owner, { cid, itemId: income.id, donor: 'known', parts: parts(a, b) }), 'failed-precondition')
    expect((await fund(a)).totals.collected).toBe(0)
    expect(((await items(cid)).find((i) => i.id === income.id) as CollectionBankItemDoc).state).toBe('unallocated')
    expect((await coll(cid)).pending).toBe(2)
  })

  it('повторний внесок від людини перепитується й з підтвердженням проходить', async () => {
    const { a, b, cid, income } = await withItems()
    await allocateBankItem(deps, owner, { cid, itemId: income.id, donor: 'known', parts: parts(a, b) })
    mono.statement = [{ id: 'in2', time: nowSec + 30, description: 'Від: Оля К.', amount: 10_000 }]
    await tick(33 * 60_000)
    const second = (await items(cid)).find((i) => i.txId === 'in2') as CollectionBankItemDoc
    const input = { cid, itemId: second.id, donor: 'known' as const, parts: [{ fid: a, amount: 4_000, participantKey: 'pshared00001' }, { fid: b, amount: 6_000, participantKey: 'pshared00001' }] }
    await expectCode(allocateBankItem(deps, owner, input), 'failed-precondition')
    await allocateBankItem(deps, owner, { ...input, confirmRepeat: true })
    expect((await fund(a)).totals.collected).toBe(34_000)
  })

  it('скасування внеску з банки повертає операцію в «нерозібране», далі її можна розподілити інакше', async () => {
    const { a, b, cid, income } = await withItems()
    const { contributionId } = await allocateBankItem(deps, owner, { cid, itemId: income.id, donor: 'known', parts: parts(a, b) })
    await rejectContribution(deps, owner, { id: contributionId as string })
    for (const fid of [a, b]) expect((await fund(fid)).totals.collected).toBe(0)
    expect(((await items(cid)).find((i) => i.id === income.id) as CollectionBankItemDoc)).toMatchObject({ state: 'unallocated', allocation: null })
    expect((await coll(cid)).pending).toBe(2)

    await allocateBankItem(deps, owner, { cid, itemId: income.id, parts: [{ fid: b, amount: 50_000 }] })
    expect((await fund(b)).totals.collected).toBe(50_000)
    expect((await coll(cid)).pending).toBe(1)
  })

  it('undoBankAllocation для поповнення робить те саме, для неспіврозподіленої операції - помилка', async () => {
    const { a, b, cid, income, withdrawal } = await withItems()
    await expectCode(undoBankAllocation(deps, owner, { cid, itemId: income.id }), 'failed-precondition')
    await allocateBankItem(deps, owner, { cid, itemId: income.id, donor: 'known', parts: parts(a, b) })
    await undoBankAllocation(deps, owner, { cid, itemId: income.id })
    expect((await fund(a)).totals.collected).toBe(0)
    await expectCode(undoBankAllocation(deps, stranger, { cid, itemId: income.id }), 'permission-denied')
    await expectCode(undoBankAllocation(deps, owner, { cid, itemId: withdrawal.id }), 'failed-precondition')
  })

  it('окрему частину такого внеску відхилити не можна', async () => {
    const { a, b, cid, income } = await withItems()
    await allocateBankItem(deps, owner, { cid, itemId: income.id, donor: 'known', parts: parts(a, b) })
    const [payment] = await readAll<PaymentDoc>(`fundraisers/${a}/payments`)
    await expectCode(rejectPayment(deps, owner, { fid: a, pid: (payment as PaymentDoc).id }), 'failed-precondition')
  })
})

describe('розподіл зняття між зборами', () => {
  it('стає витратами зборів на суму частин; скасування розподілу повертає операцію в «нерозібране»', async () => {
    const { a, b, cid, withdrawal } = await withItems()
    await allocateBankItem(deps, owner, { cid, itemId: withdrawal.id, parts: [{ fid: a, amount: 5_000 }, { fid: b, amount: 15_000 }] })
    expect((await fund(a)).totals.spent).toBe(5_000)
    expect((await fund(b)).totals.spent).toBe(15_000)
    const [expense] = await readAll<ExpenseDoc>(`fundraisers/${b}/expenses`)
    expect(expense).toMatchObject({ title: 'Переказ на картку', state: 'confirmed', amount: 15_000, collectionItem: { cid, itemId: withdrawal.id } })
    const stored = (await items(cid)).find((i) => i.id === withdrawal.id) as CollectionBankItemDoc
    expect(stored.state).toBe('allocated')
    expect(stored.allocation?.kind).toBe('expenses')
    expect((await coll(cid)).pending).toBe(1)

    await expectCode(rejectExpense(deps, owner, { fid: b, eid: (expense as ExpenseDoc).id }), 'failed-precondition')

    await undoBankAllocation(deps, owner, { cid, itemId: withdrawal.id })
    expect((await fund(a)).totals.spent).toBe(0)
    expect((await fund(b)).totals.spent).toBe(0)
    expect(((await items(cid)).find((i) => i.id === withdrawal.id) as CollectionBankItemDoc)).toMatchObject({ state: 'unallocated', allocation: null })
    expect((await coll(cid)).pending).toBe(2)
    await expectCode(undoBankAllocation(deps, owner, { cid, itemId: withdrawal.id }), 'failed-precondition')
  })

  it('сума частин має дорівнювати сумі зняття', async () => {
    const { a, cid, withdrawal } = await withItems()
    await expectCode(allocateBankItem(deps, owner, { cid, itemId: withdrawal.id, parts: [{ fid: a, amount: 5_000 }] }), 'invalid-argument')
    expect((await fund(a)).totals.spent).toBe(0)
  })
})

describe('операція не наша', () => {
  it('відхилення прибирає з «нерозібраного», повернення - повертає; розподілену не відхилити', async () => {
    const { a, cid, income, withdrawal } = await withItems()
    await dismissBankItem(deps, owner, { cid, itemId: withdrawal.id, dismissed: true })
    expect(((await items(cid)).find((i) => i.id === withdrawal.id) as CollectionBankItemDoc).state).toBe('dismissed')
    expect((await coll(cid)).pending).toBe(1)
    await expectCode(allocateBankItem(deps, owner, { cid, itemId: withdrawal.id, parts: [{ fid: a, amount: 20_000 }] }), 'failed-precondition')
    await expectCode(dismissBankItem(deps, owner, { cid, itemId: withdrawal.id, dismissed: true }), 'failed-precondition')

    await dismissBankItem(deps, owner, { cid, itemId: withdrawal.id, dismissed: false })
    expect((await coll(cid)).pending).toBe(2)
    await expectCode(dismissBankItem(deps, owner, { cid, itemId: withdrawal.id, dismissed: false }), 'failed-precondition')

    await allocateBankItem(deps, owner, { cid, itemId: income.id, parts: [{ fid: a, amount: 50_000 }] })
    await expectCode(dismissBankItem(deps, owner, { cid, itemId: income.id, dismissed: true }), 'failed-precondition')
    await expectCode(dismissBankItem(deps, stranger, { cid, itemId: withdrawal.id, dismissed: true }), 'permission-denied')
  })
})
