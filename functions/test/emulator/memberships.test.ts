import { beforeEach, describe, expect, it } from 'vitest'
import type { JournalDoc, MemberDoc, MembershipDoc } from '@zbyraika/shared'
import { createFundraiser } from '../../src/fundraisers'
import { addMembership, claimReceipt, removeMembership, revokeMember } from '../../src/members'
import { blockFundraiser } from '../../src/moderation'
import { addPayment } from '../../src/payments'
import { LIMITS } from '../../src/config'
import { clearDb, fundraiserInput, makeDeps, member, owner, read, readAll, stranger, superAdmin, type TestDeps } from './helpers'

let deps: TestDeps

beforeEach(async () => {
  await clearDb()
  deps = makeDeps()
})

async function expectCode(promise: Promise<unknown>, expected: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error, `очікувалась помилка ${expected}`).not.toBeNull()
  expect((error as { code?: string }).code).toBe(expected)
}

const create = async (extra: Record<string, unknown> = {}) => (await createFundraiser(deps, owner, fundraiserInput(extra))).fid
const membership = (uid: string, fid: string) => read<MembershipDoc>(`users/${uid}/memberships/${fid}`)
const journal = (fid: string) => readAll<JournalDoc>(`fundraisers/${fid}/journal`)

describe('ручна відмітка в списку «Де я учасник»', () => {
  it('додає відмітку лише в особистий список: власник нічого не бачить і доступу немає', async () => {
    const fid = await create({ title: 'Ремонт даху' })
    const before = (await journal(fid)).length
    const result = await addMembership(deps, member, { fid })
    expect(result).toEqual({ fid, source: 'manual', added: true })
    expect(await membership(member.uid, fid)).toMatchObject({ fid, title: 'Ремонт даху', participant: null, source: 'manual', joinedAt: deps.clock.t })

    // Нічого на боці збору: ні запису учасника, ні події в журналі власника.
    expect(await read(`fundraisers/${fid}/members/${member.uid}`)).toBeUndefined()
    expect(await readAll(`fundraisers/${fid}/members`)).toEqual([])
    expect((await journal(fid)).length).toBe(before)
  })

  it('повторне додавання нічого не змінює; приєднаний учасник лишається приєднаним', async () => {
    const fid = await create()
    await addMembership(deps, member, { fid })
    deps.clock.t += 5_000
    expect(await addMembership(deps, member, { fid })).toEqual({ fid, source: 'manual', added: false })
    expect((await membership(member.uid, fid))?.joinedAt).toBe(deps.clock.t - 5_000)

    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 1_000, method: 'cash' })
    await claimReceipt(deps, stranger, { code: receiptCode })
    expect(await addMembership(deps, stranger, { fid })).toEqual({ fid, source: 'joined', added: false })
  })

  it('не додається: невідомий, заблокований, власний збір, некоректний код', async () => {
    const fid = await create()
    await expectCode(addMembership(deps, owner, { fid }), 'failed-precondition')
    await expectCode(addMembership(deps, member, { fid: '0nonexistent1' }), 'not-found')
    await expectCode(addMembership(deps, member, { fid: 'login' }), 'invalid-argument')
    await expectCode(addMembership(deps, member, {}), 'invalid-argument')
    await blockFundraiser(deps, superAdmin, { fid, blocked: true, reason: 'тест' })
    await expectCode(addMembership(deps, member, { fid }), 'failed-precondition')
    expect(await membership(member.uid, fid)).toBeUndefined()
  })

  it('ліміт ручних відміток на акаунт; приєднані до ліміту не рахуються', async () => {
    const fids: string[] = []
    for (let i = 0; i < 3; i++) fids.push(await create({ title: `Збір ${i}` }))
    // Ліміт зменшуємо до 2 для швидкого тесту.
    const original = LIMITS.manualMemberships
    ;(LIMITS as { manualMemberships: number }).manualMemberships = 2
    try {
      await addMembership(deps, member, { fid: fids[0] as string })
      await addMembership(deps, member, { fid: fids[1] as string })
      await expectCode(addMembership(deps, member, { fid: fids[2] as string }), 'resource-exhausted')
      // Відмітку можна прибрати, а місце - зайняти іншою.
      await removeMembership(deps, member, { fid: fids[0] as string })
      await addMembership(deps, member, { fid: fids[2] as string })
    } finally {
      ;(LIMITS as { manualMemberships: number }).manualMemberships = original
    }
  })
})

describe('приєднання за чеком перезаписує ручну відмітку', () => {
  it('відмітка стає участю: з доступом до учасників і записом у журналі власника', async () => {
    const fid = await create()
    await addMembership(deps, member, { fid })
    deps.clock.t += 10_000
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 5_000, method: 'cash' })
    const result = await claimReceipt(deps, member, { code: receiptCode })
    expect(result).toMatchObject({ fid, joined: true })
    expect(await membership(member.uid, fid)).toMatchObject({ source: 'joined', joinedAt: deps.clock.t })
    expect(await read<MemberDoc>(`fundraisers/${fid}/members/${member.uid}`)).toMatchObject({ uid: member.uid })
    expect((await journal(fid)).filter((j) => j.action === 'member.join')).toHaveLength(1)
  })

  it('новий запис учасника має джерело joined', async () => {
    const fid = await create()
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 5_000, method: 'cash' })
    await claimReceipt(deps, member, { code: receiptCode })
    expect((await membership(member.uid, fid))?.source).toBe('joined')
  })
})

describe('прибрати зі списку', () => {
  it('ручну відмітку прибирає без наслідків: журнал власника без змін', async () => {
    const fid = await create()
    await addMembership(deps, member, { fid })
    const before = (await journal(fid)).length
    expect(await removeMembership(deps, member, { fid })).toEqual({ ok: true, left: false })
    expect(await membership(member.uid, fid)).toBeUndefined()
    expect((await journal(fid)).length).toBe(before)
  })

  it('«покинути збір»: зникають запис учасника й доступ, подія в журналі, повернутись можна за чеком', async () => {
    const fid = await create()
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 5_000, method: 'cash' })
    await claimReceipt(deps, member, { code: receiptCode })
    expect(await removeMembership(deps, member, { fid })).toEqual({ ok: true, left: true })
    expect(await membership(member.uid, fid)).toBeUndefined()
    expect(await read(`fundraisers/${fid}/members/${member.uid}`)).toBeUndefined()
    expect((await journal(fid)).filter((j) => j.action === 'member.leave')).toHaveLength(1)

    // Блокування немає: той самий код чека знову приєднує.
    expect(await claimReceipt(deps, member, { code: receiptCode })).toMatchObject({ joined: true })
    expect((await membership(member.uid, fid))?.source).toBe('joined')
  })

  it('відкликаний власником (revoke) лишається заблокованим, а вихід нікого не розблоковує', async () => {
    const fid = await create()
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 5_000, method: 'cash' })
    await claimReceipt(deps, member, { code: receiptCode })
    await revokeMember(deps, owner, { fid, uid: member.uid })
    await removeMembership(deps, member, { fid })
    await expectCode(claimReceipt(deps, member, { code: receiptCode }), 'permission-denied')
  })

  it('повторне й чуже прибирання безпечні: працює лише з власним записом', async () => {
    const fid = await create()
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 5_000, method: 'cash' })
    await claimReceipt(deps, member, { code: receiptCode })
    expect(await removeMembership(deps, stranger, { fid })).toEqual({ ok: true, left: false })
    expect(await membership(member.uid, fid)).toBeDefined()
    await removeMembership(deps, member, { fid })
    expect(await removeMembership(deps, member, { fid })).toEqual({ ok: true, left: false })
  })

  it('запис без поля source (створений до цієї можливості) вважається приєднаним', async () => {
    const fid = await create()
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 5_000, method: 'cash' })
    await claimReceipt(deps, member, { code: receiptCode })
    await deps.db.doc(`users/${member.uid}/memberships/${fid}`).update({ source: (await import('firebase-admin/firestore')).FieldValue.delete() })
    expect((await membership(member.uid, fid))?.source).toBeUndefined()
    expect(await addMembership(deps, member, { fid })).toEqual({ fid, source: 'joined', added: false })
    expect(await removeMembership(deps, member, { fid })).toEqual({ ok: true, left: true })
  })
})
