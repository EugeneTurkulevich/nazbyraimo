import { beforeEach, describe, expect, it } from 'vitest'
import type { CollectionView, FundraiserDoc, JournalDoc, MemberDoc } from '@zbyraika/shared'
import { createCollection, setCollectionMembers, updateCollection } from '../../src/collections'
import { createFundraiser, updateFundraiser } from '../../src/fundraisers'
import { assignMember, claimReceipt, revokeMember } from '../../src/members'
import { addPayment, rejectPayment } from '../../src/payments'
import { blockFundraiser } from '../../src/moderation'
import {
  T0,
  clearDb,
  fundraiserInput,
  makeDeps,
  member,
  owner,
  read,
  readAll,
  readFundraiser,
  stranger,
  superAdmin,
  type TestDeps,
} from './helpers'

let deps: TestDeps

beforeEach(async () => {
  await clearDb()
  deps = makeDeps()
})

const create = async (extra: Record<string, unknown> = {}) => (await createFundraiser(deps, owner, fundraiserInput(extra))).fid
const colView = (cid: string) => read<CollectionView>(`collections/${cid}/views/public`)
const flats = { kind: 'range', label: 'квартира', min: 1, max: 10 }

async function expectCode(promise: Promise<unknown>, expected: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error, `очікувалась помилка ${expected}`).not.toBeNull()
  expect((error as { code?: string }).code).toBe(expected)
}

describe('колекції зборів', () => {
  it('картки зборів, спільна сума й оновлення при нових платежах', async () => {
    const f1 = await create({ title: 'Дах' })
    const f2 = await create({ title: 'Двір' })
    const { cid } = await createCollection(deps, owner, { title: 'Усі збори', showCombinedSum: true })
    expect(cid).toMatch(/^1[a-z0-9]{12}$/)
    expect((await setCollectionMembers(deps, owner, { cid, add: [f1, f2] })).added).toEqual([f1, f2])

    let view = await colView(cid)
    expect(view?.cards.map((c) => c.title)).toEqual(['Дах', 'Двір'])
    expect(view?.combinedSum).toBe(0)

    await addPayment(deps, owner, { fid: f1, amount: 30_000, method: 'cash' })
    await addPayment(deps, owner, { fid: f2, amount: 12_000, method: 'cash' })
    view = await colView(cid)
    expect(view?.combinedSum).toBe(42_000)
    expect(view?.combinedCount).toBe(2)
    expect(((await readFundraiser(f1)) as FundraiserDoc).inCollections).toEqual([cid])
  })

  it('спільна сума враховує лише збори, що публічно показують зібране', async () => {
    const open = await create()
    const closed = await create({ visibility: { collected: 'participants' } })
    const { cid } = await createCollection(deps, owner, { title: 'К', showCombinedSum: true })
    await setCollectionMembers(deps, owner, { cid, add: [open, closed] })
    await addPayment(deps, owner, { fid: open, amount: 10_000, method: 'cash' })
    await addPayment(deps, owner, { fid: closed, amount: 99_000, method: 'cash' })
    const view = await colView(cid)
    expect(view?.combinedSum).toBe(10_000)
    expect(view?.combinedCount).toBe(1)
    expect(view?.cards.find((c) => c.id === closed)?.collected).toBeNull()

    // Власник збору вирішує показати суму публічно: колекція оновлюється без дій її власника.
    await updateFundraiser(deps, owner, { fid: closed, patch: { visibility: { collected: 'public' } } })
    expect((await colView(cid))?.combinedSum).toBe(109_000)
  })

  it('колекція може містити збори різних користувачів, без згоди їхніх власників', async () => {
    const mine = await create()
    const { cid } = await createCollection(deps, stranger, { title: 'Чужа колекція' })
    await setCollectionMembers(deps, stranger, { cid, add: [mine] })
    expect((await colView(cid))?.cards).toHaveLength(1)
  })

  it('вимкнена спільна сума не показується; видалення збору з колекції', async () => {
    const f1 = await create()
    const { cid } = await createCollection(deps, owner, { title: 'К' })
    await setCollectionMembers(deps, owner, { cid, add: [f1] })
    expect((await colView(cid))?.combinedSum).toBeNull()

    await updateCollection(deps, owner, { cid, patch: { showCombinedSum: true, title: 'Нова назва' } })
    expect(await colView(cid)).toMatchObject({ combinedSum: 0, title: 'Нова назва' })

    expect((await setCollectionMembers(deps, owner, { cid, remove: [f1] })).removed).toEqual([f1])
    expect((await colView(cid))?.cards).toEqual([])
    expect(((await readFundraiser(f1)) as FundraiserDoc).inCollections).toEqual([])
  })

  it('права й обмеження', async () => {
    const f1 = await create()
    const { cid } = await createCollection(deps, owner, { title: 'К' })
    await expectCode(setCollectionMembers(deps, stranger, { cid, add: [f1] }), 'permission-denied')
    await expectCode(updateCollection(deps, stranger, { cid, patch: { title: 'Хак' } }), 'permission-denied')
    await expectCode(setCollectionMembers(deps, owner, { cid, add: ['0zzzzzzzzzzzz'] }), 'not-found')
    await expectCode(setCollectionMembers(deps, owner, { cid, add: ['1abcdefghijkl'] }), 'invalid-argument')
    await expectCode(setCollectionMembers(deps, owner, { cid: f1, add: [] }), 'invalid-argument')
  })

  it('заблокований збір не потрапляє в колекцію і зникає з неї при блокуванні', async () => {
    const f1 = await create()
    const { cid } = await createCollection(deps, owner, { title: 'К' })
    await setCollectionMembers(deps, owner, { cid, add: [f1] })
    await blockFundraiser(deps, superAdmin, { fid: f1, blocked: true })
    expect((await colView(cid))?.cards).toEqual([])
    const f2 = await create()
    await blockFundraiser(deps, superAdmin, { fid: f2, blocked: true })
    await expectCode(setCollectionMembers(deps, owner, { cid, add: [f2] }), 'failed-precondition')
  })
})

describe('чеки й учасники', () => {
  async function setup() {
    const fid = await create({ audience: flats })
    const { pid, receiptCode } = await addPayment(deps, owner, { fid, amount: 40_000, method: 'cash', donor: 'known', participantKey: '5' })
    return { fid, pid, receiptCode }
  }

  it('код з чека привʼязує акаунт до збору; повторна привʼязка нічого не дублює', async () => {
    const { fid, pid, receiptCode } = await setup()
    expect(await claimReceipt(deps, member, { code: receiptCode })).toEqual({ fid, joined: true, fids: [fid], offer: null })
    const m = await read<MemberDoc>(`fundraisers/${fid}/members/member`)
    expect(m).toMatchObject({ uid: 'member', ownerUid: 'owner', displayName: 'Сусід', participant: null, viaPaymentId: pid })
    expect(await read(`users/member/memberships/${fid}`)).toMatchObject({ fid, title: 'Ремонт даху', participant: null })

    expect(await claimReceipt(deps, member, { code: receiptCode })).toEqual({ fid, joined: false, fids: [fid], offer: null })
    expect(await readAll(`fundraisers/${fid}/members`)).toHaveLength(1)
    const joins = (await readAll<JournalDoc>(`fundraisers/${fid}/journal`)).filter((j) => j.action === 'member.join')
    expect(joins).toHaveLength(1)
  })

  it('код багаторазовий: кілька акаунтів → один і той самий збір', async () => {
    const { fid, receiptCode } = await setup()
    await claimReceipt(deps, member, { code: receiptCode })
    await claimReceipt(deps, stranger, { code: receiptCode })
    expect(await readAll(`fundraisers/${fid}/members`)).toHaveLength(2)
  })

  it('власник збору не стає учасником власного збору', async () => {
    const { fid, receiptCode } = await setup()
    expect(await claimReceipt(deps, owner, { code: receiptCode })).toEqual({ fid, joined: false, fids: [fid], offer: null })
    expect(await readAll(`fundraisers/${fid}/members`)).toHaveLength(0)
  })

  it('невідомий або некоректний код - not-found, після 10 невдач акаунт блокується на годину', async () => {
    const { receiptCode } = await setup()
    await expectCode(claimReceipt(deps, member, { code: '2zzzzzzzzzzzz' }), 'not-found')
    await expectCode(claimReceipt(deps, member, { code: 'login' }), 'not-found')
    for (let i = 0; i < 8; i++) await expectCode(claimReceipt(deps, member, { code: '2zzzzzzzzzzzz' }), 'not-found')
    // 10 невдач позаду: навіть правильний код не приймається.
    await expectCode(claimReceipt(deps, member, { code: receiptCode }), 'resource-exhausted')
    // Інший акаунт не страждає.
    expect((await claimReceipt(deps, stranger, { code: receiptCode })).joined).toBe(true)
    // Через годину ліміт знімається.
    deps.clock.t = T0 + 61 * 60_000
    expect((await claimReceipt(deps, member, { code: receiptCode })).joined).toBe(true)
  })

  it('відхилений платіж робить код недійсним', async () => {
    const { fid, pid, receiptCode } = await setup()
    await rejectPayment(deps, owner, { fid, pid })
    await expectCode(claimReceipt(deps, member, { code: receiptCode }), 'not-found')
  })

  it('відкликання доступу видаляє учасника й не дає привʼязатись повторно', async () => {
    const { fid, receiptCode } = await setup()
    await claimReceipt(deps, member, { code: receiptCode })
    await revokeMember(deps, owner, { fid, uid: 'member' })
    expect(await read(`fundraisers/${fid}/members/member`)).toBeUndefined()
    expect(await read(`users/member/memberships/${fid}`)).toBeUndefined()
    await expectCode(claimReceipt(deps, member, { code: receiptCode }), 'permission-denied')
    await expectCode(revokeMember(deps, stranger, { fid, uid: 'member' }), 'permission-denied')
  })

  it('адмін привʼязує акаунт до позиції словника (і відвʼязує)', async () => {
    const { fid, receiptCode } = await setup()
    await claimReceipt(deps, member, { code: receiptCode })
    await assignMember(deps, owner, { fid, uid: 'member', participantKey: '5' })
    expect((await read<MemberDoc>(`fundraisers/${fid}/members/member`))?.participant).toEqual({ key: '5', name: 'квартира 5' })
    expect((await read<{ participant: unknown }>(`users/member/memberships/${fid}`))?.participant).toEqual({ key: '5', name: 'квартира 5' })

    await expectCode(assignMember(deps, owner, { fid, uid: 'member', participantKey: '99' }), 'invalid-argument')
    await assignMember(deps, owner, { fid, uid: 'member' })
    expect((await read<MemberDoc>(`fundraisers/${fid}/members/member`))?.participant).toBeNull()
    await expectCode(assignMember(deps, owner, { fid, uid: 'nobody', participantKey: '5' }), 'not-found')
  })

  it('заблокований збір не приймає привʼязку', async () => {
    const { fid, receiptCode } = await setup()
    await blockFundraiser(deps, superAdmin, { fid, blocked: true })
    await expectCode(claimReceipt(deps, member, { code: receiptCode }), 'failed-precondition')
  })
})
