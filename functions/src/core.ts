import { logger } from 'firebase-functions/logger'
import { HttpsError } from 'firebase-functions/https'
import type { Auth } from 'firebase-admin/auth'
import type { DocumentReference, Firestore, Transaction } from 'firebase-admin/firestore'
import {
  buildCard,
  buildCollectionView,
  buildViews,
  contentHash,
  isId,
  shouldAutoClose,
  type CollectionDoc,
  type EntityType,
  type FundraiserDoc,
  type JournalAction,
  type JournalDoc,
} from '@zbyraika/shared'

/** Залежності сервісів. У тестах підставляються детерміновані реалізації. */
export interface Deps {
  db: Firestore
  auth: Auth
  now: () => number
  id: (type: EntityType) => string
  fetch: typeof fetch
  /** Ключ шифрування токенів (base64, 32 байти). */
  encKey: () => string
}

/** Хто виконує дію. */
export interface Actor {
  uid: string
  displayName?: string
  isSuperAdmin?: boolean
  /** Email акаунта й чи він підтверджений (для запрошень у товариства за email). */
  email?: string
  emailVerified?: boolean
}

// ---------- Посилання на документи ----------

export const fundraiserRef = (db: Firestore, fid: string): DocumentReference => db.doc(`fundraisers/${fid}`)
export const collectionRef = (db: Firestore, cid: string): DocumentReference => db.doc(`collections/${cid}`)
export const viewRef = (db: Firestore, fid: string, which: 'public' | 'participants'): DocumentReference =>
  db.doc(`fundraisers/${fid}/views/${which}`)
export const stateRef = (db: Firestore, fid: string): DocumentReference => db.doc(`fundraisers/${fid}/private/state`)

// ---------- Помилки й валідація ----------

/** Мінімальний інтерфейс схеми zod, потрібний для розбору входу. */
export interface Parsable<T> {
  safeParse(
    data: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: { message: string; path: PropertyKey[] }[] } }
}

export function fail(code: ConstructorParameters<typeof HttpsError>[0], message: string, details?: unknown): HttpsError {
  return new HttpsError(code, message, details)
}

/** Розбір входу схемою zod; перша помилка стає зрозумілою invalid-argument. */
export function parse<T>(schema: Parsable<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (result.success) return result.data
  const issue = result.error.issues[0]
  const path = issue?.path.length ? ` (${issue.path.map(String).join('.')})` : ''
  throw fail('invalid-argument', `${issue?.message ?? 'Некоректні дані'}${path}`)
}

/** Дії лише для адміністратора додатку (claim `admin`). */
export function requireSuperAdmin(actor: Actor): void {
  if (!actor.isSuperAdmin) throw fail('permission-denied', 'Потрібні права адміністратора додатку')
}

export function assertId(value: string, type: EntityType): void {
  if (!isId(value, type)) throw fail('invalid-argument', 'Некоректний код')
}

// ---------- Читання з перевіркою прав ----------

export async function loadOwnedFundraiser(
  tx: Transaction,
  deps: Deps,
  fid: string,
  actor: Actor,
  opts: { allowBlocked?: boolean; allowDeleted?: boolean } = {},
): Promise<FundraiserDoc> {
  assertId(fid, 'fundraiser')
  const snap = await tx.get(fundraiserRef(deps.db, fid))
  if (!snap.exists) throw fail('not-found', 'Збір не знайдено')
  const f = snap.data() as FundraiserDoc
  if (f.ownerUid !== actor.uid) throw fail('permission-denied', 'Це не ваш збір')
  if (f.status === 'blocked' && !opts.allowBlocked) throw fail('failed-precondition', 'Збір заблоковано')
  // У кошику збір лише для читання: усі зміни (платежі, витрати, налаштування) відхиляються, поки його не відновлено.
  if (f.status === 'deleted' && !opts.allowDeleted) throw fail('failed-precondition', 'Збір у кошику. Відновіть його, щоб вносити зміни')
  return f
}

export function assertOpen(f: FundraiserDoc): void {
  if (f.status === 'completed') throw fail('failed-precondition', 'Збір завершено. Відновіть його, щоб вносити зміни')
}

// ---------- Журнал ----------

export function writeJournal(
  tx: Transaction,
  deps: Deps,
  f: Pick<FundraiserDoc, 'id' | 'ownerUid'>,
  actorUid: string,
  action: JournalAction,
  targetId: string | null,
  summary: string,
  details: Record<string, unknown> = {},
): void {
  const ref = deps.db.collection(`fundraisers/${f.id}/journal`).doc()
  const entry: JournalDoc = {
    id: ref.id,
    ownerUid: f.ownerUid,
    at: deps.now(),
    actorUid,
    action,
    targetId,
    summary,
    details,
  }
  tx.set(ref, entry)
}

// ---------- Запис збору разом з проєкціями ----------

/**
 * Записує адмін-документ і ті проєкції, зміст яких змінився (порівняння відбитків).
 * Повертає документ у тому вигляді, в якому його записано.
 */
export function writeFundraiser(tx: Transaction, deps: Deps, f: FundraiserDoc): FundraiserDoc {
  const now = deps.now()
  const views = buildViews(f, now)
  const hashes = { public: contentHash(views.public), participants: contentHash(views.participants) }
  if (hashes.public !== f.viewHashes.public) tx.set(viewRef(deps.db, f.id, 'public'), views.public)
  if (hashes.participants !== f.viewHashes.participants) {
    tx.set(viewRef(deps.db, f.id, 'participants'), views.participants)
  }
  const next: FundraiserDoc = { ...f, viewHashes: hashes, updatedAt: now }
  tx.set(fundraiserRef(deps.db, f.id), next)
  return next
}

/** Автозакриття збору, якщо досягнуто ціль. Повертає true, якщо статус змінено. */
export function applyAutoClose(tx: Transaction, deps: Deps, f: FundraiserDoc, actorUid: string): boolean {
  if (!shouldAutoClose(f)) return false
  f.status = 'completed'
  f.completedAt = deps.now()
  writeJournal(tx, deps, f, actorUid, 'fundraiser.status', f.id, 'Автозакриття: ціль досягнута')
  return true
}

// ---------- Колекції ----------

export function writeCollection(tx: Transaction, deps: Deps, c: CollectionDoc): CollectionDoc {
  const now = deps.now()
  const view = buildCollectionView(c, now)
  const hash = contentHash(view)
  if (hash !== c.viewHash) tx.set(deps.db.doc(`collections/${c.id}/views/public`), view)
  const next: CollectionDoc = { ...c, viewHash: hash, updatedAt: now }
  tx.set(collectionRef(deps.db, c.id), next)
  return next
}

/**
 * Після зміни збору оновлює його картки в колекціях, до яких він входить.
 * Best-effort: помилка не повинна ламати основну операцію (є ручне оновлення).
 */
export async function refreshCollections(deps: Deps, f: FundraiserDoc): Promise<void> {
  if (f.inCollections.length === 0) return
  const card = buildCard(f)
  const serialized = JSON.stringify(card)
  for (const cid of f.inCollections) {
    try {
      await deps.db.runTransaction(async (tx) => {
        const snap = await tx.get(collectionRef(deps.db, cid))
        if (!snap.exists) return
        const c = snap.data() as CollectionDoc
        if (!c.fundraiserIds.includes(f.id)) return
        if (JSON.stringify(c.cards[f.id]) === serialized) return
        writeCollection(tx, deps, { ...c, cards: { ...c.cards, [f.id]: card } })
      })
    } catch (error) {
      logger.error('refreshCollections failed', { cid, fid: f.id, error: String(error) })
    }
  }
}

// ---------- Ліміти ----------

/**
 * Ковзне вікно: не більше `max` подій за `windowMs` для (uid, bucket).
 * `consume=false` лише перевіряє, не записуючи.
 */
export async function rateLimit(
  deps: Deps,
  uid: string,
  bucket: string,
  max: number,
  windowMs: number,
  opts: { consume?: boolean } = {},
): Promise<void> {
  const consume = opts.consume ?? true
  const ref = deps.db.doc(`rateLimits/${uid}`)
  await deps.db.runTransaction(async (tx) => {
    const now = deps.now()
    const snap = await tx.get(ref)
    const data = (snap.data() ?? {}) as Record<string, number[]>
    const recent = (data[bucket] ?? []).filter((t) => now - t < windowMs)
    if (recent.length >= max) throw fail('resource-exhausted', 'Забагато спроб. Спробуйте пізніше')
    if (consume) tx.set(ref, { ...data, [bucket]: [...recent, now] })
  })
}
