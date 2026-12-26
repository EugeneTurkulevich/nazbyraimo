import type { UserRecord } from 'firebase-admin/auth'
import {
  adminUidSchema,
  adminUsersListSchema,
  adminUsersStatsSchema,
  recentActions,
  type AdminAction,
  type AdminActionDoc,
  type AdminUserCounts,
  type AdminUserDetail,
  type AdminUserFundraiser,
  type AdminUserRow,
  type AdminUsersPage,
  type FundraiserDoc,
} from '@zbyraika/shared'
import { fail, parse, requireSuperAdmin, type Actor, type Deps } from './core'

/** Скільки акаунтів віддає Firebase Authentication за один запит (максимум). */
const PAGE = 1000
const MAX_FUNDRAISERS = 100
const LOG_LIMIT = 20

const millis = (value: string | null | undefined): number | null => {
  if (!value) return null
  const at = Date.parse(value)
  return Number.isNaN(at) ? null : at
}

export function rowOf(user: UserRecord): AdminUserRow {
  return {
    uid: user.uid,
    email: user.email ?? null,
    emailVerified: user.emailVerified,
    displayName: user.displayName ?? null,
    providers: user.providerData.map((p) => p.providerId),
    disabled: user.disabled,
    admin: user.customClaims?.admin === true,
    createdAt: millis(user.metadata.creationTime),
    lastSignInAt: millis(user.metadata.lastSignInTime),
    lastSeenAt: millis(user.metadata.lastRefreshTime),
  }
}

/** Акаунт за UID; відсутній - зрозуміла помилка `not-found`. */
export async function getAuthUser(deps: Deps, uid: string): Promise<UserRecord> {
  try {
    return await deps.auth.getUser(uid)
  } catch (error) {
    if ((error as { code?: string }).code === 'auth/user-not-found') throw fail('not-found', 'Користувача не знайдено')
    throw error
  }
}

/** Запис у журнал керування користувачами (лише сервер: клієнтам `adminActions` закрито). */
export async function writeAdminLog(deps: Deps, actor: Actor, action: AdminAction, targetUid: string, details: Record<string, unknown> = {}): Promise<void> {
  const ref = deps.db.collection('adminActions').doc()
  const entry: AdminActionDoc = { id: ref.id, at: deps.now(), actorUid: actor.uid, actorName: actor.displayName ?? actor.email ?? actor.uid, action, targetUid, details }
  await ref.set(entry)
}

async function countOf(query: { count(): { get(): Promise<{ data(): { count: number } }> } }): Promise<number> {
  return (await query.count().get()).data().count
}

/**
 * Порція акаунтів (до 1000) і, для першої порції, загальні лічильники платформи. Пошук, фільтри й сортування робить
 * екран: Firebase Authentication не вміє їх на сервері, а сотень акаунтів вистачає для одного запиту.
 */
export async function listUsersForAdmin(deps: Deps, actor: Actor, raw: unknown): Promise<AdminUsersPage> {
  requireSuperAdmin(actor)
  const { pageToken } = parse(adminUsersListSchema, raw)
  const page = await deps.auth.listUsers(PAGE, pageToken)
  const platform = pageToken
    ? null
    : {
        fundraisers: await countOf(deps.db.collection('fundraisers')),
        collections: await countOf(deps.db.collection('collections')),
        societies: await countOf(deps.db.collection('societies')),
      }
  return { users: page.users.map(rowOf), nextPageToken: page.pageToken ?? null, platform }
}

/** Лічильники для видимих рядків списку: лише числа, без вмісту приватних товариств. */
export async function countUsersForAdmin(deps: Deps, actor: Actor, raw: unknown): Promise<{ counts: AdminUserCounts[] }> {
  requireSuperAdmin(actor)
  const { uids } = parse(adminUsersStatsSchema, raw)
  const counts = await Promise.all(
    [...new Set(uids)].map(async (uid): Promise<AdminUserCounts> => {
      const [fundraisers, societies, memberships] = await Promise.all([
        countOf(deps.db.collection('fundraisers').where('ownerUid', '==', uid)),
        countOf(deps.db.collection(`users/${uid}/societies`)),
        countOf(deps.db.collection(`users/${uid}/memberships`)),
      ])
      return { uid, fundraisers, societies, memberships }
    }),
  )
  return { counts }
}

const fundraiserRow = (f: FundraiserDoc): AdminUserFundraiser => ({
  id: f.id,
  title: f.title,
  status: f.status,
  collected: f.totals.collected,
  spent: f.totals.spent,
  paymentsCount: f.totals.paymentsCount,
  expensesCount: f.totals.expensesCount,
  pending: f.pending,
  societyId: f.societyId ?? null,
  createdAt: f.createdAt,
  updatedAt: f.updatedAt,
})

/**
 * Картка користувача: акаунт, статистика використання (створені сутності, збори з сумами, дії за добу) й журнал
 * керування. Склад товариств і збори, де людина лише учасник, не показуються: адміністратор бачить тільки кількість.
 */
export async function userDetailForAdmin(deps: Deps, actor: Actor, raw: unknown): Promise<AdminUserDetail> {
  requireSuperAdmin(actor)
  const { uid } = parse(adminUidSchema, raw)
  const user = await getAuthUser(deps, uid)
  const owned = deps.db.collection('fundraisers').where('ownerUid', '==', uid)
  const [profile, fundraisers, fundraiserCount, collections, contributions, peopleLists, societies, memberships, reportsFiled, limits, log] = await Promise.all([
    deps.db.doc(`users/${uid}`).get(),
    owned.orderBy('createdAt', 'desc').limit(MAX_FUNDRAISERS).get(),
    countOf(owned),
    countOf(deps.db.collection('collections').where('ownerUid', '==', uid)),
    countOf(deps.db.collection('contributions').where('ownerUid', '==', uid)),
    countOf(deps.db.collection('peopleLists').where('ownerUid', '==', uid)),
    countOf(deps.db.collection(`users/${uid}/societies`)),
    countOf(deps.db.collection(`users/${uid}/memberships`)),
    countOf(deps.db.collection('reports').where('reporterUid', '==', uid)),
    deps.db.doc(`rateLimits/${uid}`).get(),
    deps.db.collection('adminActions').where('targetUid', '==', uid).orderBy('at', 'desc').limit(LOG_LIMIT).get(),
  ])
  const nick = (profile.data() as { nick?: unknown } | undefined)?.nick
  return {
    user: rowOf(user),
    nick: typeof nick === 'string' && nick.trim() ? nick.trim() : null,
    counts: { fundraisers: fundraiserCount, collections, contributions, peopleLists, societies, memberships, reportsFiled },
    fundraisers: fundraisers.docs.map((doc) => fundraiserRow(doc.data() as FundraiserDoc)),
    actions: recentActions(limits.data(), deps.now()),
    log: log.docs.map((doc) => doc.data() as AdminActionDoc),
  }
}

/** Завершує всі сесії користувача: він має увійти знову (акаунт лишається активним). */
export async function signOutUserForAdmin(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  requireSuperAdmin(actor)
  const { uid } = parse(adminUidSchema, raw)
  await getAuthUser(deps, uid)
  await deps.auth.revokeRefreshTokens(uid)
  await writeAdminLog(deps, actor, 'user.signout', uid)
  return { ok: true }
}
