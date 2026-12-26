import { logger } from 'firebase-functions/logger'
import type { DocumentReference, Transaction } from 'firebase-admin/firestore'
import {
  DAY,
  DELETION,
  SERIOUS_HINT,
  SERIOUS_REASON_TEXT,
  assessDeletion,
  fundraiserDeleteSchema,
  fundraiserFidSchema,
  type CollectionDoc,
  type DeletionAssessment,
  type ExpenseDoc,
  type FundraiserDeletion,
  type FundraiserDoc,
  type PaymentDoc,
  type SocietyDoc,
} from '@zbyraika/shared'
import {
  assertId,
  collectionRef,
  fail,
  fundraiserRef,
  loadOwnedFundraiser,
  parse,
  writeCollection,
  writeFundraiser,
  writeJournal,
  type Actor,
  type Deps,
} from './core'
import { prepareReconcile, societyRef } from './society-core'

/** Скільки платежів і витрат переглядаємо, шукаючи звʼязки з внесками й розподілами (збір «з пробними даними» має їх мало). */
const SCAN_LIMIT = 300
const BATCH = 400

export interface DeletionPreview {
  status: FundraiserDoc['status']
  level: DeletionAssessment['level']
  /** Людські причини, чому збір серйозний. */
  reasons: string[]
  /** Те, що заважає видаленню незалежно від рівня (внесок на кілька зборів, колекція з банкою). */
  blockers: string[]
  retentionDays: number
  /** Чи може саме цей користувач видалити збір зараз. */
  canDelete: boolean
  deletion: FundraiserDeletion | null
}

interface Evaluation {
  assessment: DeletionAssessment
  blockers: string[]
  collections: CollectionDoc[]
}

/** Оцінює збір для видалення. Лише читає, тож викликається в транзакції до будь-яких записів. */
async function evaluate(tx: Transaction, deps: Deps, f: FundraiserDoc): Promise<Evaluation> {
  const col = (name: string) => deps.db.collection(`fundraisers/${f.id}/${name}`)
  const [members, bankItems, payments, expenses, collectionSnaps] = await Promise.all([
    // Учасники, що самі приєднались за чеком; автоматичні учасники збору на товаристві серйозності не додають.
    tx.get(col('members').where('viaPaymentId', '!=', null).limit(1)),
    tx.get(col('bankItems').limit(1)),
    tx.get(col('payments').limit(SCAN_LIMIT)),
    tx.get(col('expenses').limit(SCAN_LIMIT)),
    f.inCollections.length > 0 ? tx.getAll(...f.inCollections.map((cid) => collectionRef(deps.db, cid))) : Promise.resolve([]),
  ])
  const live = payments.docs.map((d) => d.data() as PaymentDoc).filter((p) => p.state !== 'rejected')
  const liveExpenses = expenses.docs.map((d) => d.data() as ExpenseDoc).filter((e) => e.state !== 'rejected')
  const collections = collectionSnaps.filter((s) => s.exists).map((s) => s.data() as CollectionDoc)

  const blockers: string[] = []
  if (live.some((p) => p.contributionId) || liveExpenses.some((e) => e.collectionItem)) {
    blockers.push('Збір входить у внесок на кілька зборів чи розподіл операції банки колекції. Спершу скасуйте їх (внесок скасовується цілком).')
  }
  const withJar = collections.find((c) => (c.jars ?? []).length > 0)
  if (withJar) blockers.push(`Збір входить у колекцію з банкою «${withJar.title}». Спершу приберіть його з колекції.`)

  const assessment = assessDeletion(f, {
    hasMembers: !members.empty,
    hasBankItems: !bankItems.empty,
    hasBankPayments: live.some((p) => p.method === 'jar'),
  })
  return { assessment, blockers, collections }
}

function summary(by: FundraiserDeletion['by'], level: FundraiserDeletion['level']): string {
  if (by === 'auto') return 'Порожній збір без активності автоматично переміщено в кошик'
  if (by === 'admin') return 'Збір видалено адміністратором додатку (у кошик)'
  return level === 'empty' ? 'Порожній збір видалено' : 'Збір переміщено в кошик'
}

/**
 * Переносить збір у кошик: проєкції порожніє, збір зникає з колекцій, банки відключаються (їх, як і чужі
 * відмітки та чеки, чекає остаточне стирання). Усі читання вже мають бути зроблені.
 */
function trashInTx(
  tx: Transaction,
  deps: Deps,
  f: FundraiserDoc,
  ev: Evaluation,
  by: FundraiserDeletion['by'],
  actorUid: string,
  reason: string | null,
): FundraiserDoc {
  const now = deps.now()
  const days = by === 'owner' && ev.assessment.level === 'empty' ? DELETION.retentionEmptyDays : DELETION.retentionDays
  const deletion: FundraiserDeletion = {
    at: now,
    purgeAt: now + days * DAY,
    by,
    level: ev.assessment.level,
    reason,
    prevStatus: f.status === 'completed' ? 'completed' : 'active',
  }
  for (const c of ev.collections) {
    const cards = { ...c.cards }
    delete cards[f.id]
    writeCollection(tx, deps, { ...c, fundraiserIds: c.fundraiserIds.filter((id) => id !== f.id), cards })
  }
  for (const jar of f.methods.jars) tx.delete(deps.db.doc(`activeJars/${f.id}__${jar.jarId}`))
  writeJournal(tx, deps, f, actorUid, 'fundraiser.delete', f.id, summary(by, ev.assessment.level), {
    by,
    level: ev.assessment.level,
    reason,
    purgeAt: deletion.purgeAt,
    jarsDisconnected: f.methods.jars.length,
  })
  return writeFundraiser(tx, deps, {
    ...f,
    status: 'deleted',
    methods: { ...f.methods, jars: [] },
    inCollections: [],
    deletion,
  })
}

function toPreview(f: FundraiserDoc, ev: Evaluation, actor: Actor): DeletionPreview {
  const blocked = ev.blockers.length > 0
  const ownerCan = ev.assessment.level !== 'serious'
  return {
    status: f.status,
    level: ev.assessment.level,
    reasons: ev.assessment.reasons.map((r) => SERIOUS_REASON_TEXT[r]),
    blockers: ev.blockers,
    retentionDays: ev.assessment.retentionDays,
    canDelete: f.status !== 'deleted' && !blocked && (actor.isSuperAdmin === true || ownerCan),
    deletion: f.deletion ?? null,
  }
}

/** Що станеться, якщо видалити збір: рівень, причини, перешкоди. Для екрана налаштувань. */
export async function previewDeletion(deps: Deps, actor: Actor, raw: unknown): Promise<DeletionPreview> {
  const { fid } = parse(fundraiserFidSchema, raw)
  assertId(fid, 'fundraiser')
  let preview!: DeletionPreview
  await deps.db.runTransaction(async (tx) => {
    const snap = await tx.get(fundraiserRef(deps.db, fid))
    if (!snap.exists) throw fail('not-found', 'Збір не знайдено')
    const f = snap.data() as FundraiserDoc
    if (f.ownerUid !== actor.uid && !actor.isSuperAdmin) throw fail('permission-denied', 'Це не ваш збір')
    preview = toPreview(f, await evaluate(tx, deps, f), actor)
  })
  return preview
}

function confirmTitle(f: FundraiserDoc, given: string | undefined): void {
  if ((given ?? '').trim() !== f.title.trim()) {
    throw fail('invalid-argument', 'Впишіть назву збору точно так, як вона записана, щоб підтвердити видалення')
  }
}

/**
 * Видалення власником. Порожній збір видаляється одразу (стирається через 7 днів), збір з пробними даними -
 * лише з підтвердженням назви (стирається через 30 днів), «серйозний» - тільки через адміністратора додатку.
 */
export async function deleteFundraiser(deps: Deps, actor: Actor, raw: unknown): Promise<{ status: FundraiserDoc['status']; purgeAt: number | null }> {
  const input = parse(fundraiserDeleteSchema, raw)
  let written!: FundraiserDoc
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, input.fid, actor, { allowDeleted: true })
    if (f.status === 'deleted') {
      written = f
      return
    }
    const ev = await evaluate(tx, deps, f)
    if (ev.blockers.length > 0) throw fail('failed-precondition', ev.blockers.join(' '))
    if (ev.assessment.level === 'serious') {
      throw fail('failed-precondition', `${SERIOUS_HINT} (${ev.assessment.reasons.map((r) => SERIOUS_REASON_TEXT[r]).join(', ')})`, {
        reason: 'deletion-serious',
        reasons: ev.assessment.reasons,
      })
    }
    if (ev.assessment.level === 'trial') confirmTitle(f, input.confirmTitle)
    written = trashInTx(tx, deps, f, ev, 'owner', actor.uid, null)
  })
  return { status: written.status, purgeAt: written.deletion?.purgeAt ?? null }
}

/** Видалення адміністратором додатку: будь-який рівень, обов'язкова причина, стирання через 30 днів. */
export async function adminDeleteFundraiser(deps: Deps, actor: Actor, raw: unknown): Promise<{ status: FundraiserDoc['status']; purgeAt: number | null }> {
  if (!actor.isSuperAdmin) throw fail('permission-denied', 'Потрібні права адміністратора додатку')
  const input = parse(fundraiserDeleteSchema, raw)
  assertId(input.fid, 'fundraiser')
  const reason = (input.reason ?? '').trim()
  if (reason.length < 3) throw fail('invalid-argument', 'Вкажіть причину видалення')
  let written!: FundraiserDoc
  await deps.db.runTransaction(async (tx) => {
    const snap = await tx.get(fundraiserRef(deps.db, input.fid))
    if (!snap.exists) throw fail('not-found', 'Збір не знайдено')
    const f = snap.data() as FundraiserDoc
    if (f.status === 'deleted') {
      written = f
      return
    }
    const ev = await evaluate(tx, deps, f)
    if (ev.blockers.length > 0) throw fail('failed-precondition', ev.blockers.join(' '))
    written = trashInTx(tx, deps, f, ev, 'admin', actor.uid, reason)
  })
  return { status: written.status, purgeAt: written.deletion?.purgeAt ?? null }
}

/** Відновлення з кошика: власником (крім видалених адміністратором) чи адміністратором. Банки потрібно підключити знову. */
export async function restoreFundraiser(deps: Deps, actor: Actor, raw: unknown): Promise<{ status: FundraiserDoc['status'] }> {
  const { fid } = parse(fundraiserFidSchema, raw)
  assertId(fid, 'fundraiser')
  let written!: FundraiserDoc
  await deps.db.runTransaction(async (tx) => {
    const snap = await tx.get(fundraiserRef(deps.db, fid))
    if (!snap.exists) throw fail('not-found', 'Збір не знайдено')
    const f = snap.data() as FundraiserDoc
    if (f.ownerUid !== actor.uid && !actor.isSuperAdmin) throw fail('permission-denied', 'Це не ваш збір')
    if (f.status !== 'deleted' || !f.deletion) throw fail('failed-precondition', 'Збір не в кошику')
    if (f.deletion.by === 'admin' && !actor.isSuperAdmin) {
      throw fail('permission-denied', 'Збір видалено адміністратором додатку: відновити його може лише адміністратор')
    }
    // Збір на товаристві: поки він був у кошику, склад товариства міг змінитись.
    const reconciled = await prepareReconcile(tx, deps, { ...f, status: f.deletion.prevStatus, deletion: null }, actor.uid)
    writeJournal(tx, deps, f, actor.uid, 'fundraiser.restore', f.id, 'Збір відновлено з кошика', { by: f.deletion.by })
    written = writeFundraiser(tx, deps, reconciled.f)
    reconciled.write()
  })
  return { status: written.status }
}

// ---------- Остаточне стирання й автоприбирання ----------

async function deleteRefs(deps: Deps, refs: DocumentReference[]): Promise<void> {
  for (let i = 0; i < refs.length; i += BATCH) {
    const batch = deps.db.batch()
    for (const ref of refs.slice(i, i + BATCH)) batch.delete(ref)
    await batch.commit()
  }
}

/**
 * Остаточно стирає збір у кошику: усі підзбірки, чеки й посилання на них, чужі відмітки в списках «Де я учасник»,
 * залишки черги банок і токен Telegram. Не стирає нічого, якщо збір не в кошику чи час ще не настав.
 */
export async function purgeFundraiser(deps: Deps, fid: string): Promise<boolean> {
  assertId(fid, 'fundraiser')
  const snap = await fundraiserRef(deps.db, fid).get()
  if (!snap.exists) return false
  const f = snap.data() as FundraiserDoc
  if (f.status !== 'deleted' || !f.deletion || f.deletion.purgeAt > deps.now()) return false

  const payments = await deps.db.collection(`fundraisers/${fid}/payments`).select('receiptCode').get()
  const codes = new Set<string>()
  for (const doc of payments.docs) {
    const code = (doc.data() as { receiptCode?: string | null }).receiptCode
    if (code) codes.add(code)
  }
  await deleteRefs(deps, [...codes].flatMap((code) => [deps.db.doc(`receipts/${code}`), deps.db.doc(`receiptLinks/${code}`)]))

  const marks = await deps.db.collectionGroup('memberships').where('fid', '==', fid).get()
  await deleteRefs(deps, marks.docs.map((d) => d.ref))
  const jars = await deps.db.collection('activeJars').where('fid', '==', fid).get()
  await deleteRefs(deps, jars.docs.map((d) => d.ref))
  await deps.db.doc(`secrets/${fid}`).delete()

  await deps.db.recursiveDelete(fundraiserRef(deps.db, fid))
  if (f.societyId) await releaseFromSociety(deps, f.societyId, fid)
  return true
}

/** Остаточно стертий збір більше не числиться на товаристві (учасників і відмітки вже стерто разом зі збором). */
async function releaseFromSociety(deps: Deps, sid: string, fid: string): Promise<void> {
  await deps.db.runTransaction(async (tx) => {
    const snap = await tx.get(societyRef(deps, sid))
    if (!snap.exists) return
    const society = snap.data() as SocietyDoc
    if (!society.attachments.some((a) => a.id === fid)) return
    tx.set(societyRef(deps, sid), { ...society, attachments: society.attachments.filter((a) => a.id !== fid), updatedAt: deps.now() })
  })
}

/** Стирає збори, строк яких у кошику минув. Помилка одного збору не зупиняє решту. */
export async function purgeDueFundraisers(deps: Deps): Promise<number> {
  const due = await deps.db
    .collection('fundraisers')
    .where('status', '==', 'deleted')
    .where('deletion.purgeAt', '<=', deps.now())
    .limit(50)
    .get()
  let purged = 0
  for (const doc of due.docs) {
    try {
      if (await purgeFundraiser(deps, doc.id)) purged++
    } catch (error) {
      logger.error('purgeFundraiser failed', { fid: doc.id, error: String(error) })
    }
  }
  return purged
}

/**
 * Порожні збори без жодної активності `idleDays` днів переносить у кошик (стирання - ще через 30 днів).
 * Збір з платежами, витратами, учасниками чи банками автоматично не чіпається ніколи.
 */
export async function sweepAbandonedFundraisers(deps: Deps): Promise<number> {
  const cutoff = deps.now() - DELETION.idleDays * DAY
  const idle = await deps.db
    .collection('fundraisers')
    .where('totals.paymentsCount', '==', 0)
    .where('totals.expensesCount', '==', 0)
    .where('updatedAt', '<', cutoff)
    .orderBy('updatedAt')
    .limit(200)
    .get()
  let moved = 0
  for (const doc of idle.docs) {
    try {
      let trashed = false
      await deps.db.runTransaction(async (tx) => {
        trashed = false
        const snap = await tx.get(doc.ref)
        if (!snap.exists) return
        const f = snap.data() as FundraiserDoc
        if ((f.status !== 'active' && f.status !== 'completed') || f.updatedAt >= cutoff) return
        const ev = await evaluate(tx, deps, f)
        if (ev.assessment.level !== 'empty' || ev.blockers.length > 0) return
        trashInTx(tx, deps, f, ev, 'auto', 'system', null)
        trashed = true
      })
      if (trashed) moved++
    } catch (error) {
      logger.error('sweepAbandoned failed', { fid: doc.id, error: String(error) })
    }
  }
  return moved
}

/** Щоденне обслуговування: спершу стирання, потім автоприбирання. */
export async function housekeeping(deps: Deps): Promise<{ purged: number; moved: number }> {
  const purged = await purgeDueFundraisers(deps)
  const moved = await sweepAbandonedFundraisers(deps)
  return { purged, moved }
}
