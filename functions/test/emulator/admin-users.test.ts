import { beforeEach, describe, expect, it } from 'vitest'
import type { AdminActionDoc } from '@zbyraika/shared'
import { countUsersForAdmin, listUsersForAdmin, signOutUserForAdmin, userDetailForAdmin } from '../../src/admin-users'
import { createFundraiser } from '../../src/fundraisers'
import { blockUser } from '../../src/moderation'
import { addPayment } from '../../src/payments'
import { T0, clearDb, fundraiserInput, makeDeps, owner, readAll, stranger, superAdmin, type TestDeps } from './helpers'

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

/** Запис користувача так, як його віддає Firebase Authentication. */
const record = (uid: string, patch: Record<string, unknown> = {}) => ({
  uid,
  email: `${uid}@example.com`,
  emailVerified: true,
  displayName: uid,
  disabled: false,
  customClaims: undefined as Record<string, unknown> | undefined,
  metadata: { creationTime: 'Wed, 14 Oct 2026 10:00:00 GMT', lastSignInTime: 'Thu, 15 Oct 2026 08:00:00 GMT', lastRefreshTime: 'Thu, 15 Oct 2026 11:30:00 GMT' },
  providerData: [{ providerId: 'password' }],
  ...patch,
})

const logs = () => readAll<AdminActionDoc>('adminActions')

describe('права', () => {
  it('усе лише для адміністратора додатку', async () => {
    await expectCode(listUsersForAdmin(deps, owner, {}), 'permission-denied')
    await expectCode(countUsersForAdmin(deps, owner, { uids: ['owner'] }), 'permission-denied')
    await expectCode(userDetailForAdmin(deps, owner, { uid: 'owner' }), 'permission-denied')
    await expectCode(signOutUserForAdmin(deps, owner, { uid: 'owner' }), 'permission-denied')
    expect(deps.authMock.listUsers).not.toHaveBeenCalled()
    expect(deps.authMock.revokeRefreshTokens).not.toHaveBeenCalled()
  })
})

describe('список користувачів', () => {
  it('віддає акаунти з датами, правами й загальними лічильниками платформи (лише першу порцію)', async () => {
    deps.authMock.listUsers.mockResolvedValueOnce({
      users: [record('owner'), record('boss', { customClaims: { admin: true } }), record('bad', { disabled: true, emailVerified: false, email: undefined, displayName: undefined, metadata: {} })],
      pageToken: 'next-1',
    })
    await createFundraiser(deps, owner, fundraiserInput())
    await createFundraiser(deps, stranger, fundraiserInput({ title: 'Інший' }))
    await deps.db.doc('collections/1aaaaaaaaaaaa').set({ ownerUid: 'owner' })
    await deps.db.doc('societies/3aaaaaaaaaaaa').set({ title: 'Двір', memberUids: [] })

    const page = await listUsersForAdmin(deps, superAdmin, {})
    expect(deps.authMock.listUsers).toHaveBeenCalledWith(1000, undefined)
    expect(page.nextPageToken).toBe('next-1')
    expect(page.platform).toEqual({ fundraisers: 2, collections: 1, societies: 1 })
    expect(page.users[0]).toEqual({
      uid: 'owner',
      email: 'owner@example.com',
      emailVerified: true,
      displayName: 'owner',
      providers: ['password'],
      disabled: false,
      admin: false,
      createdAt: Date.UTC(2026, 9, 14, 10),
      lastSignInAt: Date.UTC(2026, 9, 15, 8),
      lastSeenAt: Date.UTC(2026, 9, 15, 11, 30),
    })
    expect(page.users[1]?.admin).toBe(true)
    expect(page.users[2]).toMatchObject({ uid: 'bad', disabled: true, emailVerified: false, email: null, displayName: null, createdAt: null, lastSeenAt: null })
  })

  it('наступна порція йде за токеном і без загальних лічильників', async () => {
    deps.authMock.listUsers.mockResolvedValueOnce({ users: [record('a')], pageToken: undefined })
    const page = await listUsersForAdmin(deps, superAdmin, { pageToken: 'next-1' })
    expect(deps.authMock.listUsers).toHaveBeenCalledWith(1000, 'next-1')
    expect(page.platform).toBeNull()
    expect(page.nextPageToken).toBeNull()
  })
})

describe('лічильники рядків', () => {
  it('збори, товариства й відмітки кожного; без повторів у запиті', async () => {
    await createFundraiser(deps, owner, fundraiserInput())
    await createFundraiser(deps, owner, fundraiserInput({ title: 'Другий' }))
    await deps.db.doc('users/owner/societies/3aaaaaaaaaaaa').set({ sid: '3aaaaaaaaaaaa' })
    await deps.db.doc('users/owner/memberships/0bbbbbbbbbbbb').set({ fid: '0bbbbbbbbbbbb' })
    await deps.db.doc('users/owner/memberships/0cccccccccccc').set({ fid: '0cccccccccccc' })
    const result = await countUsersForAdmin(deps, superAdmin, { uids: ['owner', 'owner', 'stranger'] })
    expect(result.counts).toEqual([
      { uid: 'owner', fundraisers: 2, societies: 1, memberships: 2 },
      { uid: 'stranger', fundraisers: 0, societies: 0, memberships: 0 },
    ])
  })

  it('не більше 25 за раз і хоча б один', async () => {
    await expectCode(countUsersForAdmin(deps, superAdmin, { uids: [] }), 'invalid-argument')
    await expectCode(countUsersForAdmin(deps, superAdmin, { uids: Array.from({ length: 26 }, (_, i) => `u${i}`) }), 'invalid-argument')
  })
})

describe('картка користувача', () => {
  it('статистика використання: збори із сумами, створені сутності, дії за добу, нік', async () => {
    deps.authMock.getUser.mockResolvedValueOnce(record('owner'))
    const first = await createFundraiser(deps, owner, fundraiserInput({ title: 'Перший' }))
    deps.clock.t += 1000
    const second = await createFundraiser(deps, owner, fundraiserInput({ title: 'Другий' }))
    await addPayment(deps, owner, { fid: first.fid, amount: 25_000, method: 'cash' })
    await addPayment(deps, owner, { fid: first.fid, amount: 5_000, method: 'cash' })
    await deps.db.doc('users/owner').set({ nick: 'Староста' }, { merge: true })
    await deps.db.doc('users/owner/societies/3aaaaaaaaaaaa').set({ sid: '3aaaaaaaaaaaa', title: 'Приватне товариство' })
    await deps.db.doc('contributions/c1').set({ ownerUid: 'owner' })
    await deps.db.doc('peopleLists/l1').set({ ownerUid: 'owner' })
    await deps.db.doc('reports/r1').set({ reporterUid: 'owner', resolved: false, createdAt: 1 })
    await createFundraiser(deps, stranger, fundraiserInput({ title: 'Чужий' }))

    const detail = await userDetailForAdmin(deps, superAdmin, { uid: 'owner' })
    expect(detail.user).toMatchObject({ uid: 'owner', email: 'owner@example.com', admin: false })
    expect(detail.nick).toBe('Староста')
    expect(detail.counts).toEqual({ fundraisers: 2, collections: 0, contributions: 1, peopleLists: 1, societies: 1, memberships: 0, reportsFiled: 1 })
    // Найновіший збір першим; чужого збору немає.
    expect(detail.fundraisers.map((f) => f.title)).toEqual(['Другий', 'Перший'])
    expect(detail.fundraisers.find((f) => f.id === first.fid)).toMatchObject({ status: 'active', collected: 30_000, paymentsCount: 2, expensesCount: 0, spent: 0, societyId: null })
    expect(detail.fundraisers.find((f) => f.id === second.fid)?.collected).toBe(0)
    expect(detail.actions).toEqual({ fundraiserCreate: 2 })
    expect(detail.log).toEqual([])
    // Приватне товариство не розкривається: лише кількість.
    expect(JSON.stringify(detail)).not.toContain('Приватне товариство')
  })

  it('дії старші за добу не рахуються', async () => {
    deps.authMock.getUser.mockResolvedValueOnce(record('owner'))
    await createFundraiser(deps, owner, fundraiserInput())
    deps.clock.t = T0 + 25 * 3_600_000
    deps.authMock.getUser.mockResolvedValueOnce(record('owner'))
    const detail = await userDetailForAdmin(deps, superAdmin, { uid: 'owner' })
    expect(detail.actions).toEqual({})
  })

  it('нема такого користувача - not-found; нема даних - порожня статистика', async () => {
    deps.authMock.getUser.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'auth/user-not-found' }))
    await expectCode(userDetailForAdmin(deps, superAdmin, { uid: 'ghost' }), 'not-found')
    deps.authMock.getUser.mockResolvedValueOnce(record('newbie'))
    const empty = await userDetailForAdmin(deps, superAdmin, { uid: 'newbie' })
    expect(empty.counts).toEqual({ fundraisers: 0, collections: 0, contributions: 0, peopleLists: 0, societies: 0, memberships: 0, reportsFiled: 0 })
    expect(empty.fundraisers).toEqual([])
    expect(empty.nick).toBeNull()
  })
})

describe('керування', () => {
  it('вихід з усіх пристроїв відкликає сесії й пишеться в журнал', async () => {
    deps.authMock.getUser.mockResolvedValueOnce(record('owner'))
    await signOutUserForAdmin(deps, superAdmin, { uid: 'owner' })
    expect(deps.authMock.revokeRefreshTokens).toHaveBeenCalledWith('owner')
    expect(deps.authMock.updateUser).not.toHaveBeenCalled()
    expect(await logs()).toEqual([expect.objectContaining({ action: 'user.signout', targetUid: 'owner', actorUid: 'root', actorName: 'Root', at: T0 })])
  })

  it('вихід для неіснуючого користувача - not-found, нічого не відкликається', async () => {
    deps.authMock.getUser.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'auth/user-not-found' }))
    await expectCode(signOutUserForAdmin(deps, superAdmin, { uid: 'ghost' }), 'not-found')
    expect(deps.authMock.revokeRefreshTokens).not.toHaveBeenCalled()
    expect(await logs()).toEqual([])
  })

  it('блокування вимикає акаунт, блокує збори й лишає слід у журналі; розблокування так само', async () => {
    await createFundraiser(deps, owner, fundraiserInput())
    const blocked = await blockUser(deps, superAdmin, { uid: 'owner', blocked: true })
    expect(blocked.affectedFundraisers).toBe(1)
    expect(deps.authMock.updateUser).toHaveBeenCalledWith('owner', { disabled: true })
    expect(deps.authMock.revokeRefreshTokens).toHaveBeenCalledWith('owner')
    deps.clock.t += 1000
    await blockUser(deps, superAdmin, { uid: 'owner', blocked: false, blockFundraisers: true })
    const entries = (await logs()).sort((a, b) => a.at - b.at)
    expect(entries.map((e) => [e.action, e.targetUid, e.details])).toEqual([
      ['user.block', 'owner', { fundraisers: 1 }],
      ['user.unblock', 'owner', { fundraisers: 1 }],
    ])
    // Журнал показується в картці користувача, найновіше першим.
    deps.authMock.getUser.mockResolvedValueOnce(record('owner'))
    const detail = await userDetailForAdmin(deps, superAdmin, { uid: 'owner' })
    expect(detail.log.map((e) => e.action)).toEqual(['user.unblock', 'user.block'])
  })

  it('себе й іншого адміністратора заблокувати не можна', async () => {
    await expectCode(blockUser(deps, superAdmin, { uid: 'root', blocked: true }), 'failed-precondition')
    deps.authMock.getUser.mockResolvedValueOnce(record('boss', { customClaims: { admin: true } }))
    await expectCode(blockUser(deps, superAdmin, { uid: 'boss', blocked: true }), 'failed-precondition')
    expect(deps.authMock.updateUser).not.toHaveBeenCalled()
    expect(await logs()).toEqual([])
  })

  it('блокування неіснуючого акаунта - not-found', async () => {
    deps.authMock.getUser.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'auth/user-not-found' }))
    await expectCode(blockUser(deps, superAdmin, { uid: 'ghost', blocked: true }), 'not-found')
    expect(deps.authMock.updateUser).not.toHaveBeenCalled()
  })
})
