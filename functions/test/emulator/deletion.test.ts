import { beforeEach, describe, expect, it } from 'vitest'
import { DELETION, type CollectionDoc, type FundraiserDoc, type FundraiserView, type JournalDoc, type MembershipDoc } from '@zbyraika/shared'
import { addJar } from '../../src/bank'
import { createCollection, setCollectionMembers } from '../../src/collections'
import { addContribution, rejectContribution } from '../../src/contributions'
import {
  adminDeleteFundraiser,
  deleteFundraiser,
  housekeeping,
  previewDeletion,
  purgeDueFundraisers,
  purgeFundraiser,
  restoreFundraiser,
  sweepAbandonedFundraisers,
} from '../../src/deletion'
import { createFundraiser, setFundraiserStatus, updateFundraiser } from '../../src/fundraisers'
import { addMembership, claimReceipt } from '../../src/members'
import { addPayment } from '../../src/payments'
import { T0, clearDb, fundraiserInput, makeDeps, member, owner, read, readAll, readFundraiser, readView, stranger, superAdmin, type TestDeps } from './helpers'

const DAY = 86_400_000
const TOKEN = 'uMono-secret-token-123456'

let deps: TestDeps

beforeEach(async () => {
  await clearDb()
  deps = makeDeps({
    '/personal/client-info': () => ({ jars: [{ id: 'jar1', sendId: 'SEND1', title: 'На ремонт', balance: 0, currencyCode: 980 }] }),
    '/personal/statement/': () => [],
  })
})

async function expectCode(promise: Promise<unknown>, expected: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error, `очікувалась помилка ${expected}`).not.toBeNull()
  expect((error as { code?: string }).code).toBe(expected)
  return error as { code: string; message: string; details?: Record<string, unknown> }
}

const create = async (extra: Record<string, unknown> = {}) => (await createFundraiser(deps, owner, fundraiserInput({ title: 'Збір', ...extra }))).fid
const fund = async (fid: string) => (await readFundraiser(fid)) as FundraiserDoc
const journal = (fid: string) => readAll<JournalDoc>(`fundraisers/${fid}/journal`)
const exists = async (path: string) => (await deps.db.doc(path).get()).exists
const pay = (fid: string, amount = 1_000) => addPayment(deps, owner, { fid, amount, method: 'cash' })

describe('рівень збору', () => {
  it('порожній, з пробними даними, серйозний (кожна ознака окремо)', async () => {
    const empty = await create()
    expect(await previewDeletion(deps, owner, { fid: empty })).toMatchObject({ level: 'empty', canDelete: true, retentionDays: 7, blockers: [] })

    const trial = await create()
    await pay(trial, 30_000)
    expect(await previewDeletion(deps, owner, { fid: trial })).toMatchObject({ level: 'trial', canDelete: true, retentionDays: 30 })

    const many = await create()
    for (let i = 0; i <= DELETION.seriousPayments; i++) await pay(many, 100)
    expect(await previewDeletion(deps, owner, { fid: many })).toMatchObject({ level: 'serious', canDelete: false, reasons: [expect.stringContaining('платежів')] })

    const rich = await create()
    await pay(rich, DELETION.seriousCollected + 1)
    expect((await previewDeletion(deps, owner, { fid: rich })).reasons[0]).toContain('зібрано понад')

    const joined = await create()
    const { receiptCode } = await pay(joined)
    await claimReceipt(deps, member, { code: receiptCode })
    expect((await previewDeletion(deps, owner, { fid: joined })).reasons).toEqual(['є учасники з інших акаунтів'])

    const banked = await create()
    await deps.db.doc(`fundraisers/${banked}/bankItems/jar1_t1`).set({ id: 'jar1_t1', ownerUid: owner.uid, amount: 100 })
    expect((await previewDeletion(deps, owner, { fid: banked })).reasons).toEqual(['є операції з банки'])
  })

  it('адміністратор може видалити й серйозний збір (canDelete), чужий не бачить рівня', async () => {
    const many = await create()
    for (let i = 0; i <= DELETION.seriousPayments; i++) await pay(many, 100)
    expect((await previewDeletion(deps, superAdmin, { fid: many })).canDelete).toBe(true)
    await expectCode(previewDeletion(deps, stranger, { fid: many }), 'permission-denied')
    await expectCode(previewDeletion(deps, owner, { fid: '0nonexistent1' }), 'not-found')
  })
})

describe('видалення власником', () => {
  it('порожній збір: одразу в кошик на 7 днів, зникає з колекцій і не має публічного вмісту', async () => {
    const fid = await create({ title: 'Тест' })
    const other = await create({ title: 'Інший' })
    const { cid } = await createCollection(deps, owner, { title: 'К', showCombinedSum: false })
    await setCollectionMembers(deps, owner, { cid, add: [fid, other] })

    const result = await deleteFundraiser(deps, owner, { fid })
    expect(result).toEqual({ status: 'deleted', purgeAt: T0 + 7 * DAY })
    const f = await fund(fid)
    expect(f).toMatchObject({ status: 'deleted', inCollections: [], deletion: { by: 'owner', level: 'empty', prevStatus: 'active', reason: null, at: T0 } })

    for (const which of ['public', 'participants'] as const) {
      const view = (await readView(fid, which)) as FundraiserView
      expect(view.status).toBe('deleted')
      expect(JSON.stringify(view)).not.toContain('Тест')
    }
    const c = (await read<CollectionDoc>(`collections/${cid}`)) as CollectionDoc
    expect(c.fundraiserIds).toEqual([other])
    expect(Object.keys(c.cards)).toEqual([other])
    expect((await journal(fid)).some((j) => j.action === 'fundraiser.delete')).toBe(true)

    // Повторне видалення нічого не змінює.
    expect(await deleteFundraiser(deps, owner, { fid })).toEqual({ status: 'deleted', purgeAt: T0 + 7 * DAY })
  })

  it('збір з пробними даними вимагає назву, термін - 30 днів, банки відключаються', async () => {
    const fid = await create({ title: 'Пробний' })
    await pay(fid, 20_000)
    await addJar(deps, owner, { fid, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    expect(await exists(`activeJars/${fid}__jar1`)).toBe(true)

    await expectCode(deleteFundraiser(deps, owner, { fid }), 'invalid-argument')
    await expectCode(deleteFundraiser(deps, owner, { fid, confirmTitle: 'не те' }), 'invalid-argument')
    expect((await fund(fid)).status).toBe('active')

    const result = await deleteFundraiser(deps, owner, { fid, confirmTitle: ' Пробний ' })
    expect(result.purgeAt).toBe(T0 + 30 * DAY)
    const f = await fund(fid)
    expect(f.methods.jars).toEqual([])
    expect(await exists(`activeJars/${fid}__jar1`)).toBe(false)
    expect(f.deletion?.level).toBe('trial')
  })

  it('серйозний збір власник видалити не може, адміністратор - може, з причиною', async () => {
    const fid = await create({ title: 'Великий' })
    for (let i = 0; i <= DELETION.seriousPayments; i++) await pay(fid, 100)
    const error = await expectCode(deleteFundraiser(deps, owner, { fid, confirmTitle: 'Великий' }), 'failed-precondition')
    expect(error.details).toMatchObject({ reason: 'deletion-serious', reasons: ['payments'] })
    expect(error.message).toContain('адміністратор')
    expect((await fund(fid)).status).toBe('active')

    await expectCode(adminDeleteFundraiser(deps, owner, { fid, reason: 'тест' }), 'permission-denied')
    await expectCode(adminDeleteFundraiser(deps, superAdmin, { fid }), 'invalid-argument')
    await expectCode(adminDeleteFundraiser(deps, superAdmin, { fid, reason: ' ' }), 'invalid-argument')
    const result = await adminDeleteFundraiser(deps, superAdmin, { fid, reason: 'пробні дані без грошей' })
    expect(result.purgeAt).toBe(T0 + 30 * DAY)
    expect((await fund(fid)).deletion).toMatchObject({ by: 'admin', level: 'serious', reason: 'пробні дані без грошей' })
  })

  it('чужий збір видалити не можна, заблокований - теж', async () => {
    const fid = await create()
    await expectCode(deleteFundraiser(deps, stranger, { fid }), 'permission-denied')
    await expectCode(deleteFundraiser(deps, owner, { fid: 'login' }), 'invalid-argument')
    await deps.db.doc(`fundraisers/${fid}`).update({ status: 'blocked' })
    await expectCode(deleteFundraiser(deps, owner, { fid }), 'failed-precondition')
  })

  it('завершений збір повертається завершеним', async () => {
    const fid = await create()
    await setFundraiserStatus(deps, owner, { fid, status: 'completed' })
    await deleteFundraiser(deps, owner, { fid })
    expect((await fund(fid)).deletion?.prevStatus).toBe('completed')
    await restoreFundraiser(deps, owner, { fid })
    expect((await fund(fid)).status).toBe('completed')
  })
})

describe('що заважає видаленню', () => {
  it('збір з нескасованого внеску на кілька зборів: спершу скасуйте внесок', async () => {
    const a = await create({ title: 'А' })
    const b = await create({ title: 'Б' })
    const { id } = await addContribution(deps, owner, {
      method: 'cash',
      parts: [
        { fid: a, amount: 1_000 },
        { fid: b, amount: 1_000 },
      ],
    })
    const error = await expectCode(deleteFundraiser(deps, owner, { fid: a, confirmTitle: 'А' }), 'failed-precondition')
    expect(error.message).toContain('внесок на кілька зборів')
    expect((await previewDeletion(deps, owner, { fid: a })).canDelete).toBe(false)

    await rejectContribution(deps, owner, { id })
    await deleteFundraiser(deps, owner, { fid: a })
    expect((await fund(a)).status).toBe('deleted')
  })

  it('збір з колекції з банкою: спершу приберіть його з колекції', async () => {
    const fid = await create()
    const { cid } = await createCollection(deps, owner, { title: 'Банкова', showCombinedSum: false })
    await setCollectionMembers(deps, owner, { cid, add: [fid] })
    await deps.db.doc(`collections/${cid}`).update({ jars: [{ jarId: 'jar1', title: 'Б', pollMinutes: 30, since: 0, error: null }] })
    const error = await expectCode(deleteFundraiser(deps, owner, { fid }), 'failed-precondition')
    expect(error.message).toContain('Банкова')
    await setCollectionMembers(deps, owner, { cid, remove: [fid] })
    await deleteFundraiser(deps, owner, { fid })
  })
})

describe('збір у кошику тільки для читання', () => {
  it('власник не може вносити зміни, чужі - приєднуватись чи відмічати збір', async () => {
    const fid = await create()
    const { receiptCode } = await pay(fid)
    await deleteFundraiser(deps, owner, { fid, confirmTitle: 'Збір' })

    await expectCode(pay(fid), 'failed-precondition')
    await expectCode(updateFundraiser(deps, owner, { fid, patch: { title: 'Нова' } }), 'failed-precondition')
    await expectCode(setFundraiserStatus(deps, owner, { fid, status: 'completed' }), 'failed-precondition')
    await expectCode(claimReceipt(deps, member, { code: receiptCode }), 'failed-precondition')
    await expectCode(addMembership(deps, member, { fid }), 'failed-precondition')
    const { cid } = await createCollection(deps, owner, { title: 'К', showCombinedSum: false })
    await expectCode(setCollectionMembers(deps, owner, { cid, add: [fid] }), 'failed-precondition')
  })
})

describe('відновлення', () => {
  it('власник відновлює свій збір: проєкції повертаються, кошика немає; банки підключати знову', async () => {
    const fid = await create({ title: 'Повернуся' })
    await deleteFundraiser(deps, owner, { fid })
    expect(await restoreFundraiser(deps, owner, { fid })).toEqual({ status: 'active' })
    const f = await fund(fid)
    expect(f.deletion).toBeNull()
    expect(((await readView(fid, 'public')) as FundraiserView).title).toBe('Повернуся')
    expect((await journal(fid)).some((j) => j.action === 'fundraiser.restore')).toBe(true)
    await pay(fid)
  })

  it('видалений адміністратором: власник відновити не може, адміністратор - може', async () => {
    const fid = await create()
    await adminDeleteFundraiser(deps, superAdmin, { fid, reason: 'порушення правил' })
    await expectCode(restoreFundraiser(deps, owner, { fid }), 'permission-denied')
    await restoreFundraiser(deps, superAdmin, { fid })
    expect((await fund(fid)).status).toBe('active')
  })

  it('не в кошику, чужий, неіснуючий', async () => {
    const fid = await create()
    await expectCode(restoreFundraiser(deps, owner, { fid }), 'failed-precondition')
    await deleteFundraiser(deps, owner, { fid })
    await expectCode(restoreFundraiser(deps, stranger, { fid }), 'permission-denied')
    await expectCode(restoreFundraiser(deps, owner, { fid: '0nonexistent1' }), 'not-found')
  })
})

describe('остаточне стирання', () => {
  async function trashedWithTraces() {
    const fid = await create({ title: 'На стирання' })
    const keep = await create({ title: 'Лишається' })
    const { receiptCode } = await pay(fid, 5_000)
    await pay(keep, 1_000)
    await addMembership(deps, member, { fid })
    await deps.db.doc(`secrets/${fid}`).set({ tokenEnc: 'x' })
    await deleteFundraiser(deps, owner, { fid, confirmTitle: 'На стирання' })
    return { fid, keep, receiptCode }
  }

  it('до закінчення терміну нічого не стирається', async () => {
    const { fid } = await trashedWithTraces()
    deps.clock.t += 29 * DAY
    expect(await purgeDueFundraisers(deps)).toBe(0)
    expect(await purgeFundraiser(deps, fid)).toBe(false)
    expect((await fund(fid)).status).toBe('deleted')
  })

  it('після терміну зникають збір з усіма підзбірками, чеки, чужі відмітки й токен; інші збори цілі', async () => {
    const { fid, keep, receiptCode } = await trashedWithTraces()
    expect(await exists(`receipts/${receiptCode}`)).toBe(true)
    expect((await read<MembershipDoc>(`users/${member.uid}/memberships/${fid}`))?.source).toBe('manual')

    deps.clock.t += 31 * DAY
    expect(await purgeDueFundraisers(deps)).toBe(1)

    expect(await exists(`fundraisers/${fid}`)).toBe(false)
    expect(await readAll(`fundraisers/${fid}/payments`)).toEqual([])
    expect(await readAll(`fundraisers/${fid}/journal`)).toEqual([])
    expect(await readAll(`fundraisers/${fid}/views`)).toEqual([])
    expect(await exists(`receipts/${receiptCode}`)).toBe(false)
    expect(await exists(`receiptLinks/${receiptCode}`)).toBe(false)
    expect(await exists(`users/${member.uid}/memberships/${fid}`)).toBe(false)
    expect(await exists(`secrets/${fid}`)).toBe(false)

    expect((await fund(keep)).status).toBe('active')
    expect(await readAll(`fundraisers/${keep}/payments`)).toHaveLength(1)
  })

  it('активний збір ніколи не стирається, навіть якщо викликати напряму', async () => {
    const fid = await create()
    deps.clock.t += 365 * DAY
    expect(await purgeFundraiser(deps, fid)).toBe(false)
    expect(await exists(`fundraisers/${fid}`)).toBe(true)
  })
})

describe('автоприбирання порожніх зборів', () => {
  it('порожній збір без активності 30 днів іде в кошик на 30 днів, а потім стирається', async () => {
    const idle = await create({ title: 'Покинутий тест' })
    deps.clock.t += 31 * DAY
    expect(await sweepAbandonedFundraisers(deps)).toBe(1)
    const f = await fund(idle)
    expect(f).toMatchObject({ status: 'deleted', deletion: { by: 'auto', level: 'empty', purgeAt: deps.clock.t + 30 * DAY } })
    expect((await journal(idle)).find((j) => j.action === 'fundraiser.delete')?.summary).toContain('автоматично')
    // Власник може повернути, поки не стерто.
    await restoreFundraiser(deps, owner, { fid: idle })
    expect((await fund(idle)).status).toBe('active')

    // Повернений збір має свіжу активність, тож зразу знову не прибирається.
    expect(await sweepAbandonedFundraisers(deps)).toBe(0)
  })

  it('не чіпає: свіжі, з платежами чи витратами, з учасниками, з банками, заблоковані, у кошику', async () => {
    const fresh = await create({ title: 'Свіжий' })
    const paid = await create({ title: 'З платежем' })
    const withMember = await create({ title: 'З учасником' })
    const withJar = await create({ title: 'З банкою' })
    const blocked = await create({ title: 'Заблокований' })
    await pay(paid)
    await deps.db.doc(`fundraisers/${withMember}/members/someone`).set({ uid: 'someone', ownerUid: owner.uid, viaPaymentId: 'p1', viaSociety: null })
    await addJar(deps, owner, { fid: withJar, token: TOKEN, jarId: 'jar1', mode: 'fromNow' })
    await deps.db.doc(`fundraisers/${blocked}`).update({ status: 'blocked' })

    deps.clock.t += 20 * DAY
    // «Свіжий» створюємо пізніше за інших, щоб він був молодшим за 30 днів у момент прибирання.
    await deps.db.doc(`fundraisers/${fresh}`).update({ updatedAt: deps.clock.t })
    deps.clock.t += 15 * DAY
    expect(await sweepAbandonedFundraisers(deps)).toBe(0)
    for (const fid of [fresh, paid, withMember, withJar]) expect((await fund(fid)).status).toBe('active')
    expect((await fund(blocked)).status).toBe('blocked')
  })

  it('завершений порожній збір теж прибирається', async () => {
    const fid = await create()
    await setFundraiserStatus(deps, owner, { fid, status: 'completed' })
    deps.clock.t += 31 * DAY
    expect(await sweepAbandonedFundraisers(deps)).toBe(1)
    expect((await fund(fid)).deletion?.prevStatus).toBe('completed')
  })

  it('щоденне обслуговування: стирає прострочене й прибирає покинуте в одному проході', async () => {
    const old = await create({ title: 'Старий у кошику' })
    await deleteFundraiser(deps, owner, { fid: old })
    const idle = await create({ title: 'Покинутий' })
    deps.clock.t += 31 * DAY
    expect(await housekeeping(deps)).toEqual({ purged: 1, moved: 1 })
    expect(await exists(`fundraisers/${old}`)).toBe(false)
    expect((await fund(idle)).status).toBe('deleted')
  })
})
