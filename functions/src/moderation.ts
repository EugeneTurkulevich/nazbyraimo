import { isId, reportSchema, type FundraiserDoc, type FundraiserStatus, type ReportDoc } from '@zbyraika/shared'
import { LIMITS } from './config'
import {
  fail,
  fundraiserRef,
  parse,
  rateLimit,
  refreshCollections,
  requireSuperAdmin,
  stateRef,
  writeFundraiser,
  writeJournal,
  type Actor,
  type Deps,
} from './core'
import { syncJarPolling } from './fundraisers'
import { getAuthUser, writeAdminLog } from './admin-users'

/** Скарга на збір чи колекцію. Розглядає головний адмін додатку. */
export async function submitReport(deps: Deps, actor: Actor, raw: unknown): Promise<{ rid: string }> {
  const input = parse(reportSchema, raw)
  if (!isId(input.targetId, 'fundraiser') && !isId(input.targetId, 'collection')) {
    throw fail('invalid-argument', 'Скаргу можна подати на збір або колекцію')
  }
  await rateLimit(deps, actor.uid, 'report', LIMITS.reportsPerDay, 24 * 3_600_000)
  const ref = deps.db.collection('reports').doc()
  const report: ReportDoc = {
    id: ref.id,
    reporterUid: actor.uid,
    targetId: input.targetId,
    reason: input.reason,
    createdAt: deps.now(),
    resolved: false,
  }
  await ref.set(report)
  return { rid: ref.id }
}

export async function resolveReport(deps: Deps, actor: Actor, raw: { rid: string }): Promise<{ ok: true }> {
  requireSuperAdmin(actor)
  await deps.db.doc(`reports/${raw.rid}`).update({ resolved: true })
  return { ok: true }
}

/** Блокує або розблокує збір. Заблокований збір не має публічного вмісту й не опитує банки. */
export async function blockFundraiser(
  deps: Deps,
  actor: Actor,
  raw: { fid: string; blocked: boolean; reason?: string },
): Promise<{ status: FundraiserStatus }> {
  requireSuperAdmin(actor)
  if (!isId(raw.fid, 'fundraiser')) throw fail('invalid-argument', 'Некоректний код')
  let written!: FundraiserDoc
  await deps.db.runTransaction(async (tx) => {
    const [fSnap, stateSnap] = await Promise.all([tx.get(fundraiserRef(deps.db, raw.fid)), tx.get(stateRef(deps.db, raw.fid))])
    if (!fSnap.exists) throw fail('not-found', 'Збір не знайдено')
    const f = fSnap.data() as FundraiserDoc
    const prev = (stateSnap.data() as { prevStatus?: FundraiserStatus } | undefined)?.prevStatus
    let status: FundraiserStatus
    if (raw.blocked) {
      if (f.status === 'blocked') {
        written = f
        return
      }
      tx.set(stateRef(deps.db, raw.fid), { prevStatus: f.status }, { merge: true })
      status = 'blocked'
    } else {
      if (f.status !== 'blocked') {
        written = f
        return
      }
      status = prev && prev !== 'blocked' ? prev : 'active'
    }
    writeJournal(
      tx,
      deps,
      f,
      actor.uid,
      'admin.block',
      f.id,
      raw.blocked ? 'Збір заблоковано адміністратором додатку' : 'Збір розблоковано адміністратором додатку',
      { reason: raw.reason ?? null },
    )
    written = writeFundraiser(tx, deps, { ...f, status })
  })
  await syncJarPolling(deps, written)
  await refreshCollections(deps, written)
  return { status: written.status }
}

/** Повне блокування акаунта (видалення акаунтів не передбачено). За бажанням блокує його збори. */
export async function blockUser(
  deps: Deps,
  actor: Actor,
  raw: { uid: string; blocked: boolean; blockFundraisers?: boolean },
): Promise<{ affectedFundraisers: number }> {
  requireSuperAdmin(actor)
  if (!raw.uid) throw fail('invalid-argument', 'Вкажіть користувача')
  const target = await getAuthUser(deps, raw.uid)
  if (raw.blocked) {
    if (raw.uid === actor.uid) throw fail('failed-precondition', 'Свій акаунт заблокувати не можна')
    if (target.customClaims?.admin === true) throw fail('failed-precondition', 'Адміністратора спершу треба позбавити прав (npm run admin:grant -- <email> --revoke)')
  }
  await deps.auth.updateUser(raw.uid, { disabled: raw.blocked })
  if (raw.blocked) await deps.auth.revokeRefreshTokens(raw.uid)

  let affected = 0
  if (raw.blockFundraisers ?? raw.blocked) {
    const owned = await deps.db.collection('fundraisers').where('ownerUid', '==', raw.uid).limit(500).get()
    for (const doc of owned.docs) {
      const result = await blockFundraiser(deps, actor, { fid: doc.id, blocked: raw.blocked, reason: 'Акаунт власника заблоковано' })
      if ((result.status === 'blocked') === raw.blocked) affected++
    }
  }
  await writeAdminLog(deps, actor, raw.blocked ? 'user.block' : 'user.unblock', raw.uid, { fundraisers: affected })
  return { affectedFundraisers: affected }
}
