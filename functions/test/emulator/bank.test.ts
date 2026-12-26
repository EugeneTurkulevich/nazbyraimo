import { beforeEach, describe, expect, it } from 'vitest'
import type { BankItemDoc, ExpenseDoc, FundraiserDoc, PaymentDoc } from '@zbyraika/shared'
import { PAUSED_AT } from '../../src/config'
import { addJar, listJars, pollDueJars, pollJar, removeJar, setJarShow, type ActiveJarDoc } from '../../src/bank'
import { createFundraiser, setFundraiserStatus } from '../../src/fundraisers'
import { addPayment, rejectPayment, updatePayment } from '../../src/payments'
import { rejectExpense, updateExpense } from '../../src/expenses'
import {
  T0,
  clearDb,
  fundraiserInput,
  makeDeps,
  owner,
  read,
  readAll,
  readFundraiser,
  readView,
  stranger,
  type TestDeps,
} from './helpers'

const TOKEN = 'uMono-secret-token-123456'
const nowSec = Math.floor(T0 / 1000)

interface MonoState {
  statement: { id: string; time: number; description: string; amount: number; comment?: string }[]
  statementStatus: number
  calls: string[]
  /** sendId другої банки (за замовчуванням monobank його не повертає). */
  jar2SendId?: string
}

let deps: TestDeps
let mono: MonoState

function setupDeps(extraRoutes: Record<string, (url: string, init?: RequestInit) => unknown> = {}) {
  mono = { statement: [], statementStatus: 200, calls: [] }
  deps = makeDeps({
    '/personal/client-info': () => ({
      jars: [
        { id: 'jar1', sendId: 'SEND1', title: 'На ремонт', balance: 0, goal: 100_000, currencyCode: 980 },
        { id: 'jar2', sendId: mono.jar2SendId, title: 'Друга', balance: 0, currencyCode: 980 },
        { id: 'jarUSD', title: 'USD банка', balance: 0, currencyCode: 840 },
      ],
    }),
    '/personal/statement/': (url) => {
      mono.calls.push(url)
      if (mono.statementStatus !== 200) return new Response('{}', { status: mono.statementStatus })
      return mono.statement
    },
    ...extraRoutes,
  })
}

beforeEach(async () => {
  await clearDb()
  setupDeps()
})

const create = async (extra: Record<string, unknown> = {}) => (await createFundraiser(deps, owner, fundraiserInput(extra))).fid
const activeJar = async (fid: string, jarId = 'jar1') => (await read<ActiveJarDoc>(`activeJars/${fid}__${jarId}`)) as ActiveJarDoc

async function expectCode(promise: Promise<unknown>, expected: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error, `очікувалась помилка ${expected}`).not.toBeNull()
  expect((error as { code?: string }).code).toBe(expected)
}

/** Просуває годинник і виконує тік планувальника. */
async function tick(ms = 3 * 60_000) {
  deps.clock.t += ms
  return pollDueJars(deps)
}

describe('посилання на банку', () => {
  const addJar1 = async (fid: string) => addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })

  it('за замовчуванням посилання нікому не показується', async () => {
    const fid = await create()
    await addJar1(fid)
    expect((await readView(fid, 'public'))?.jars).toBeNull()
    expect((await readView(fid, 'participants'))?.jars).toBeNull()
  })

  it('«усім»: публічна проєкція отримує посилання, а після завершення збору воно зникає', async () => {
    const fid = await create()
    await addJar1(fid)
    await setJarShow(deps, owner, { fid, jarId: 'jar1', show: 'public' })
    const link = [{ title: 'На ремонт', url: 'https://send.monobank.ua/SEND1' }]
    expect((await readView(fid, 'public'))?.jars).toEqual(link)
    expect((await readView(fid, 'participants'))?.jars).toEqual(link)

    await setFundraiserStatus(deps, owner, { fid, status: 'completed' })
    expect((await readView(fid, 'public'))?.jars).toBeNull()
  })

  it('«учасникам»: публічно посилання не видно', async () => {
    const fid = await create()
    await addJar1(fid)
    await setJarShow(deps, owner, { fid, jarId: 'jar1', show: 'participants' })
    expect((await readView(fid, 'public'))?.jars).toBeNull()
    expect((await readView(fid, 'participants'))?.jars).toHaveLength(1)
    await setJarShow(deps, owner, { fid, jarId: 'jar1', show: 'hidden' })
    expect((await readView(fid, 'participants'))?.jars).toBeNull()
  })

  it('чужий збір не змінити, неіснуючу банку не показати', async () => {
    const fid = await create()
    await addJar1(fid)
    await expectCode(setJarShow(deps, stranger, { fid, jarId: 'jar1', show: 'public' }), 'permission-denied')
    await expectCode(setJarShow(deps, owner, { fid, jarId: 'nope', show: 'public' }), 'not-found')
  })

  it('банка без sendId: підтягуємо з monobank за збереженим токеном, а без нього відмовляємо', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar2', mode: 'fromNow' })
    await expectCode(setJarShow(deps, owner, { fid, jarId: 'jar2', show: 'public' }), 'failed-precondition')

    mono.jar2SendId = 'LATE2'
    await setJarShow(deps, owner, { fid, jarId: 'jar2', show: 'public' })
    expect((await readView(fid, 'public'))?.jars).toEqual([{ title: 'Друга', url: 'https://send.monobank.ua/LATE2' }])
  })

  it('повторне підключення банки (оновлення токена) зберігає вибір власника', async () => {
    const fid = await create()
    await addJar1(fid)
    await setJarShow(deps, owner, { fid, jarId: 'jar1', show: 'public' })
    await addJar1(fid)
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.methods.jars[0]).toMatchObject({ sendId: 'SEND1', show: 'public' })
  })

  it('sendId не потрапляє у відповідь списку банок за токеном', async () => {
    const { jars } = await listJars(deps, owner, { token: TOKEN })
    expect(JSON.stringify(jars)).not.toContain('SEND1')
  })
})

describe('підключення банок', () => {
  it('показує лише гривневі банки', async () => {
    const { jars } = await listJars(deps, owner, { token: TOKEN })
    expect(jars.map((j) => j.id)).toEqual(['jar1', 'jar2'])
  })

  it('невалідний токен → permission-denied (без витоку деталей)', async () => {
    setupDeps({ '/personal/client-info': () => new Response('{}', { status: 403 }) })
    await expectCode(listJars(deps, owner, { token: TOKEN }), 'permission-denied')
  })

  it('токен зберігається лише зашифрованим і лише в activeJars', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    const active = await activeJar(fid)
    expect(active.tokenEnc).toMatch(/^v1\./)
    expect(JSON.stringify(active)).not.toContain(TOKEN)

    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.methods.jars).toEqual([{ jarId: 'jar1', title: 'На ремонт', pollMinutes: 30, since: T0, error: null, sendId: 'SEND1', show: 'hidden' }])
    // Токена немає ні в документі збору, ні в проєкціях, ні в журналі.
    const everything = JSON.stringify([f, await readView(fid, 'public'), await readView(fid, 'participants'), await readAll(`fundraisers/${fid}/journal`)])
    expect(everything).not.toContain(TOKEN)
  })

  it('перевірки: чужий збір, невідома банка, валюта, ліміт банок, інтервал', async () => {
    const fid = await create()
    await expectCode(addJar(deps, stranger, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' }), 'permission-denied')
    await expectCode(addJar(deps, owner, { fid, token: TOKEN, jarId: 'nope', mode: 'fromNow' }), 'not-found')
    await expectCode(addJar(deps, owner, { fid, token: TOKEN, jarId: 'jarUSD', mode: 'fromNow' }), 'invalid-argument')
    await expectCode(addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow', pollMinutes: 1 }), 'invalid-argument')
  })

  it('видалення банки зупиняє опитування', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    await removeJar(deps, owner, { fid, jarId: 'jar1' })
    expect(await read(`activeJars/${fid}__jar1`)).toBeUndefined()
    expect(((await readFundraiser(fid)) as FundraiserDoc).methods.jars).toEqual([])
    expect((await tick()).polled).toBe(0)
  })
})

describe('опитування банки', () => {
  it('нові поповнення й зняття стають «нерозібраними» платежами/витратами і рахуються одразу', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    mono.statement = [
      { id: 'a1', time: nowSec + 10, description: 'Від: Іван П.', amount: 50_000, comment: 'кв. 5' },
      { id: 'a2', time: nowSec + 20, description: 'На картку', amount: -20_000 },
    ]
    const result = await tick()
    expect(result).toEqual({ polled: 1, imported: 2 })

    const payments = await readAll<PaymentDoc>(`fundraisers/${fid}/payments`)
    expect(payments).toHaveLength(1)
    expect(payments[0]).toMatchObject({ method: 'jar', state: 'unconfirmed', donor: 'unknown', amount: 50_000, receiptCode: null, bankItemId: 'jar1_a1' })
    expect(payments[0]?.note).toContain('Від: Іван П.')
    const expenses = await readAll<ExpenseDoc>(`fundraisers/${fid}/expenses`)
    expect(expenses[0]).toMatchObject({ state: 'unconfirmed', amount: 20_000, title: 'На картку' })
    expect(await readAll<BankItemDoc>(`fundraisers/${fid}/bankItems`)).toHaveLength(2)

    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.totals).toMatchObject({ collected: 50_000, spent: 20_000, anon: 50_000 })
    expect(f.pending).toBe(2)
    expect((await readView(fid, 'public'))?.collected).toBe(50_000)

    const jar = await activeJar(fid)
    expect(jar.lastTxSec).toBe(nowSec + 20)
    // Наступне опитування ~через 30 хв (±5%).
    expect(jar.nextPollAt - deps.clock.t).toBeGreaterThan(28 * 60_000)
    expect(jar.nextPollAt - deps.clock.t).toBeLessThan(32 * 60_000)
  })

  it('повторне опитування з тими самими записами нічого не дублює', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    mono.statement = [{ id: 'a1', time: nowSec + 10, description: 'Від: Іван', amount: 50_000 }]
    await tick()
    const result = await tick(33 * 60_000)
    expect(result).toEqual({ polled: 1, imported: 0 })
    expect(await readAll(`fundraisers/${fid}/payments`)).toHaveLength(1)
    expect(((await readFundraiser(fid)) as FundraiserDoc).totals.collected).toBe(50_000)
  })

  it('до настання часу банку не опитують', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    await tick()
    mono.calls.length = 0
    expect((await tick(10 * 60_000)).polled).toBe(0)
    expect(mono.calls).toHaveLength(0)
    expect(fid).toBeTruthy()
  })

  it('підтвердження: платіж стає підтвердженим, отримує чек і привʼязується до учасника', async () => {
    const fid = await create({ audience: { kind: 'range', label: 'квартира', min: 1, max: 10 } })
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    mono.statement = [{ id: 'a1', time: nowSec + 10, description: 'Від: Іван', amount: 50_000 }]
    await tick()
    const [payment] = await readAll<PaymentDoc>(`fundraisers/${fid}/payments`)
    expect(payment?.state).toBe('unconfirmed')

    const { receiptCode } = await updatePayment(deps, owner, {
      fid,
      pid: payment!.id,
      patch: { confirm: true, donor: 'known', participantKey: '5' },
    })
    expect(receiptCode).toMatch(/^2[a-z0-9]{12}$/)
    expect(await read(`receipts/${receiptCode}`)).toMatchObject({ amount: 50_000 })
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.totals).toMatchObject({ collected: 50_000, anon: 0 })
    expect(f.totals.byKey['5']?.shown).toBe(50_000)
    expect((await read<PaymentDoc>(`fundraisers/${fid}/payments/${payment!.id}`))?.state).toBe('confirmed')
    expect(f.pending).toBe(0)
  })

  it('підтвердження витрати з назвою й описом', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    mono.statement = [{ id: 'w1', time: nowSec + 5, description: 'Переказ на картку', amount: -30_000 }]
    await tick()
    const [expense] = await readAll<ExpenseDoc>(`fundraisers/${fid}/expenses`)
    await updateExpense(deps, owner, {
      fid,
      eid: expense!.id,
      patch: { confirm: true, title: 'Цемент', description: 'Магазин «Будмат»', links: ['https://shop.example/check/1'] },
    })
    const updated = await read<ExpenseDoc>(`fundraisers/${fid}/expenses/${expense!.id}`)
    expect(updated).toMatchObject({ state: 'confirmed', title: 'Цемент' })
    expect((await readView(fid, 'participants'))?.expenses?.[0]).toMatchObject({ title: 'Цемент', state: 'confirmed' })
    expect(((await readFundraiser(fid)) as FundraiserDoc).pending).toBe(0)
  })

  it('відхилення «нерозібраного» знімає його з лічильника й з підсумків', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    mono.statement = [
      { id: 'a1', time: nowSec + 10, description: 'Від: Іван', amount: 50_000 },
      { id: 'w1', time: nowSec + 20, description: 'Зняття', amount: -10_000 },
    ]
    await tick()
    expect(((await readFundraiser(fid)) as FundraiserDoc).pending).toBe(2)
    const [payment] = await readAll<PaymentDoc>(`fundraisers/${fid}/payments`)
    const [expense] = await readAll<ExpenseDoc>(`fundraisers/${fid}/expenses`)
    await rejectPayment(deps, owner, { fid, pid: payment!.id })
    await rejectExpense(deps, owner, { fid, eid: expense!.id })
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.pending).toBe(0)
    expect(f.totals).toMatchObject({ collected: 0, spent: 0 })
  })

  it('одну групу з кількох банок одного токена опитуємо по одній за тік', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar2', mode: 'fromNow' })
    expect((await tick()).polled).toBe(1)
    expect((await tick()).polled).toBe(1)
    expect((await tick()).polled).toBe(0)
    expect(mono.calls.filter((c) => c.includes('/jar1/'))).toHaveLength(1)
    expect(mono.calls.filter((c) => c.includes('/jar2/'))).toHaveLength(1)
  })

  it('банки з різними токенами опитуються в одному тіку', async () => {
    const f1 = await create()
    const f2 = await create()
    await addJar(deps, owner, { fid: f1, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    await addJar(deps, owner, { fid: f2, token: `${TOKEN}-other`, jarId: 'jar2', mode: 'fromNow' })
    expect((await tick()).polled).toBe(2)
  })
})

describe('одна банка - одне місце', () => {
  it('банку, що вже підключена до збору, не можна підключити до іншого збору', async () => {
    const f1 = await create({ title: 'Перший' })
    const f2 = await create({ title: 'Другий' })
    await addJar(deps, owner, { fid: f1, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    await expectCode(addJar(deps, owner, { fid: f2, token: TOKEN, jarId: 'jar1', mode: 'fromNow' }), 'failed-precondition')
    expect(((await readFundraiser(f2)) as FundraiserDoc).methods.jars).toEqual([])
    // Оновлення токена в тому самому зборі дозволене, а після відключення банка вільна.
    await addJar(deps, owner, { fid: f1, token: `${TOKEN}-new`, jarId: 'jar1', mode: 'fromNow' })
    await removeJar(deps, owner, { fid: f1, jarId: 'jar1' })
    await addJar(deps, owner, { fid: f2, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
  })
})

describe('історія', () => {
  it('режим «з існуючими транзакціями»: вікно від початку збору', async () => {
    const fid = await create({ startsAt: T0 - 3 * 86_400_000 })
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'withHistory' })
    const jar = await activeJar(fid)
    expect(jar.backfill).toEqual({ fromSec: Math.floor((T0 - 3 * 86_400_000) / 1000), toSec: nowSec })

    mono.statement = [{ id: 'old1', time: nowSec - 86_400, description: 'Від: Давній', amount: 70_000 }]
    await tick()
    expect(mono.calls[0]).toContain(`/jar1/${jar.backfill!.fromSec}/${nowSec}`)
    expect(((await readFundraiser(fid)) as FundraiserDoc).totals.collected).toBe(70_000)
    expect((await activeJar(fid)).backfill).toBeNull()
  })

  it('режим «відтепер» історію не імпортує', async () => {
    const fid = await create({ startsAt: T0 - 3 * 86_400_000 })
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    expect((await activeJar(fid)).backfill).toBeNull()
  })

  it('історія довша за 31 добу імпортується кількома кроками', async () => {
    const fid = await create({ startsAt: T0 - 70 * 86_400_000 })
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'withHistory' })
    const days = (n: number) => n * 86_400
    await tick()
    const first = await activeJar(fid)
    expect(first.backfill?.toSec).toBe(nowSec - days(31))
    await tick(2 * 60_000)
    await tick(2 * 60_000)
    expect((await activeJar(fid)).backfill).toBeNull()
    expect(mono.calls).toHaveLength(3)
  })
})

describe('помилки й стан збору', () => {
  it('429 від monobank: пауза ~90 с, без лічильника невдач', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    mono.statementStatus = 429
    await tick()
    const jar = await activeJar(fid)
    expect(jar.failCount).toBe(0)
    expect(jar.nextPollAt - deps.clock.t).toBe(90_000)
  })

  it('невалідний токен: після 3 спроб опитування зупиняється, адмін бачить причину', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    mono.statementStatus = 403
    for (let i = 0; i < 3; i++) await tick(6 * 60_000)
    expect((await activeJar(fid)).nextPollAt).toBe(PAUSED_AT)
    expect(((await readFundraiser(fid)) as FundraiserDoc).methods.jars[0]?.error).toBe('token')
    expect((await tick(10 * 60_000)).polled).toBe(0)

    // Повторне додавання з новим токеном знімає помилку.
    mono.statementStatus = 200
    await addJar(deps, owner, { fid, token: `${TOKEN}-new`, jarId: 'jar1', mode: 'fromNow' })
    expect((await activeJar(fid)).failCount).toBe(0)
    expect((await tick(0)).polled).toBe(1)
    expect(((await readFundraiser(fid)) as FundraiserDoc).methods.jars[0]?.error).toBeNull()
  })

  it('завершений збір не опитується, після відновлення опитування продовжується без втрат', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    await setFundraiserStatus(deps, owner, { fid, status: 'completed' })
    expect((await activeJar(fid)).nextPollAt).toBe(PAUSED_AT)
    mono.statement = [{ id: 'late', time: nowSec + 100, description: 'Від: Запізнілий', amount: 10_000 }]
    expect((await tick()).polled).toBe(0)

    await setFundraiserStatus(deps, owner, { fid, status: 'active' })
    deps.clock.t += 1000
    expect(await pollDueJars(deps)).toEqual({ polled: 1, imported: 1 })
    expect(((await readFundraiser(fid)) as FundraiserDoc).totals.collected).toBe(10_000)
  })

  it('автозакриття під час імпорту зупиняє опитування', async () => {
    const fid = await create({ target: { amount: 50_000, mode: 'fixed', onReach: 'autoclose' } })
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    mono.statement = [{ id: 'big', time: nowSec + 10, description: 'Від: Щедрий', amount: 50_000 }]
    await tick()
    expect(((await readFundraiser(fid)) as FundraiserDoc).status).toBe('completed')
    expect((await activeJar(fid)).nextPollAt).toBe(PAUSED_AT)
  })

  it('поповнення вручну й з банки живуть разом у підсумках', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash' })
    mono.statement = [{ id: 'a1', time: nowSec + 1, description: 'Від: Іван', amount: 5_000 }]
    await tick()
    expect(((await readFundraiser(fid)) as FundraiserDoc).totals).toMatchObject({ collected: 15_000, paymentsCount: 2 })
  })

  it('pollJar напряму: порожня відповідь лише зсуває розклад', async () => {
    const fid = await create()
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    const outcome = await pollJar(deps, await activeJar(fid))
    expect(outcome).toEqual({ imported: 0, incomeAmounts: [] })
    expect((await activeJar(fid)).nextPollAt).toBeGreaterThan(deps.clock.t)
  })
})
