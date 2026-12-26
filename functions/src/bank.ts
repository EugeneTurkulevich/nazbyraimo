import { logger } from 'firebase-functions/logger'
import type { Transaction } from 'firebase-admin/firestore'
import {
  applyExpense,
  applyPayment,
  jarAddSchema,
  jarListSchema,
  jarRemoveSchema,
  jarShowSchema,
  toPaymentSummary,
  upsertRecentExpense,
  upsertRecentPayment,
  type BankItemDoc,
  type ExpenseDoc,
  type FundraiserDoc,
  type JarConfig,
  type PaymentDoc,
} from '@zbyraika/shared'
import { LIMITS, PAUSED_AT, POLL_DEFAULT_MINUTES, POLL_MIN_MINUTES } from './config'
import {
  applyAutoClose,
  assertOpen,
  collectionRef,
  fail,
  fundraiserRef,
  loadOwnedFundraiser,
  parse,
  rateLimit,
  refreshCollections,
  writeFundraiser,
  writeJournal,
  type Actor,
  type Deps,
} from './core'
import { assertNotShared } from './shared-fund'
import { decryptSecret, encryptSecret, tokenFingerprint } from './crypto'
import { flagCollectionJarError, importCollectionItems } from './collection-import'
import { expenseEntry, syncJarPolling } from './fundraisers'
import { notifyPayments } from './telegram'

// ---------- Клієнт monobank ----------
// Документація: https://api.monobank.ua/docs/. Персональний токен дає лише читання.
// Обмеження: statement - не частіше 1 запиту на 60 с на токен, діапазон ≤ 31 доба + 1 година,
// до 500 записів у відповіді.

const MONO_BASE = 'https://api.monobank.ua'
const UAH = 980
const MAX_RANGE_SEC = 31 * 24 * 3600
const HISTORY_LIMIT_DAYS = 366
/** Кількість секунд «захлеста» живого вікна, щоб не пропустити запізнілі записи. */
const LIVE_OVERLAP_SEC = 60
const STATEMENT_PAGE = 500

export class MonoError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'MonoError'
  }
}

export interface MonoJar {
  id: string
  /** Ідентифікатор публічного посилання на поповнення банки. */
  sendId: string | null
  title: string
  balance: number
  goal: number | null
  currencyCode: number
}

export interface MonoTx {
  id: string
  /** Unix-секунди. */
  time: number
  description: string
  /** Копійки зі знаком. */
  amount: number
  comment?: string
}

async function monoGet(deps: Deps, token: string, path: string): Promise<unknown> {
  const res = await deps.fetch(`${MONO_BASE}${path}`, {
    headers: { 'X-Token': token },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new MonoError(res.status, `monobank відповів ${res.status}`)
  return res.json()
}

export async function fetchJars(deps: Deps, token: string): Promise<MonoJar[]> {
  const body = (await monoGet(deps, token, '/personal/client-info')) as {
    jars?: { id: string; sendId?: string; title?: string; balance?: number; goal?: number; currencyCode?: number }[]
  }
  return (body.jars ?? []).map((jar) => ({
    id: String(jar.id),
    sendId: typeof jar.sendId === 'string' && jar.sendId !== '' ? jar.sendId : null,
    title: jar.title ?? 'Банка',
    balance: jar.balance ?? 0,
    goal: jar.goal ?? null,
    currencyCode: jar.currencyCode ?? UAH,
  }))
}

export async function fetchStatement(
  deps: Deps,
  token: string,
  accountId: string,
  fromSec: number,
  toSec: number,
): Promise<MonoTx[]> {
  const body = (await monoGet(deps, token, `/personal/statement/${encodeURIComponent(accountId)}/${fromSec}/${toSec}`)) as unknown
  if (!Array.isArray(body)) return []
  return body.map((raw: Record<string, unknown>) => ({
    id: String(raw.id),
    time: Number(raw.time),
    description: typeof raw.description === 'string' ? raw.description : '',
    amount: Number(raw.amount),
    comment: typeof raw.comment === 'string' ? raw.comment : undefined,
  }))
}

// ---------- Стан джерела опитування ----------

/** activeJars/{fid}__{jarId}: серверна черга опитування. Токен - лише зашифрований. */
export interface ActiveJarDoc {
  /** Збір, до якого підключено банку; порожній, якщо банка належить колекції (`cid`). */
  fid: string
  /** Колекція, до якої підключено банку (операції розподіляються між її зборами). */
  cid?: string
  ownerUid: string
  jarId: string
  tokenEnc: string
  tokenId: string
  pollMinutes: number
  nextPollAt: number
  /** Час (unix-секунди) останнього побаченого запису. */
  lastTxSec: number
  /** Залишок імпорту історії: від найстаршого до найновішого, обробляється від нового до старого. */
  backfill: { fromSec: number; toSec: number } | null
  failCount: number
  errorFlagged: boolean
  createdAt: number
}

export const activeJarId = (fid: string, jarId: string) => `${fid}__${jarId}`
/** Документ черги опитування банки: ключ - збір або колекція (їхні коди не перетинаються). */
export const jarDocId = (jar: Pick<ActiveJarDoc, 'fid' | 'cid' | 'jarId'>) => activeJarId(jar.cid ?? jar.fid, jar.jarId)

// ---------- Керування банками ----------

export async function listJars(deps: Deps, actor: Actor, raw: unknown): Promise<{ jars: Omit<MonoJar, 'currencyCode' | 'sendId'>[] }> {
  const { token } = parse(jarListSchema, raw)
  await rateLimit(deps, actor.uid, 'jarList', LIMITS.jarListPerHour, 3_600_000)
  try {
    const jars = await fetchJars(deps, token)
    return {
      jars: jars.filter((j) => j.currencyCode === UAH).map(({ id, title, balance, goal }) => ({ id, title, balance, goal })),
    }
  } catch (error) {
    throw monoToHttps(error)
  }
}

export function monoToHttps(error: unknown) {
  if (error instanceof MonoError) {
    if (error.status === 401 || error.status === 403) return fail('permission-denied', 'monobank не прийняв токен')
    if (error.status === 429) return fail('resource-exhausted', 'monobank просить зачекати хвилину і повторити')
  }
  logger.warn('monobank request failed', { error: String(error) })
  return fail('unavailable', 'Не вдалося звернутися до monobank')
}

/** Перевіряє токен і наявність гривневої банки (мережевий виклик, тому до транзакції). */
export async function verifyJar(deps: Deps, token: string, jarId: string): Promise<MonoJar> {
  let jar: MonoJar | undefined
  try {
    jar = (await fetchJars(deps, token)).find((j) => j.id === jarId)
  } catch (error) {
    throw monoToHttps(error)
  }
  if (!jar) throw fail('not-found', 'Банку за цим токеном не знайдено')
  if (jar.currencyCode !== UAH) throw fail('invalid-argument', 'Підтримуються лише гривневі банки')
  return jar
}

/**
 * Одна банка - одне місце: її не можна додати ні до другого збору, ні до колекції, якщо вона вже десь
 * підключена (інакше одні й ті самі гроші рахувалися б двічі). Повторне підключення до того самого
 * місця (оновлення токена) дозволене. Про чужі підключення повідомляємо без подробиць.
 * Читає в транзакції, тож має викликатися до будь-яких записів.
 */
export async function assertJarFree(tx: Transaction, deps: Deps, actor: Actor, jarId: string, ownDocId: string): Promise<void> {
  const snap = await tx.get(deps.db.collection('activeJars').where('jarId', '==', jarId).limit(5))
  const other = snap.docs.find((doc) => doc.id !== ownDocId)
  if (!other) return
  const found = other.data() as ActiveJarDoc
  if (found.ownerUid !== actor.uid) throw fail('failed-precondition', 'Цю банку вже підключено в іншому місці')
  if (found.cid) {
    const c = await tx.get(collectionRef(deps.db, found.cid))
    const title = c.exists ? (c.data() as { title?: string }).title : undefined
    throw fail('failed-precondition', `Цю банку вже підключено до вашої колекції${title ? ` «${title}»` : ''}`)
  }
  const f = await tx.get(fundraiserRef(deps.db, found.fid))
  const title = f.exists ? (f.data() as { title?: string }).title : undefined
  throw fail('failed-precondition', `Цю банку вже підключено до вашого збору${title ? ` «${title}»` : ''}`)
}

export async function addJar(deps: Deps, actor: Actor, raw: unknown): Promise<{ jarId: string }> {
  const input = parse(jarAddSchema, raw)
  if (input.pollMinutes < POLL_MIN_MINUTES) throw fail('invalid-argument', `Мінімальний інтервал - ${POLL_MIN_MINUTES} хв`)

  const jar = await verifyJar(deps, input.token, input.jarId)
  const jarTitle = jar.title
  const jarSendId = jar.sendId

  const tokenEnc = encryptSecret(input.token, deps.encKey())
  const tokenId = tokenFingerprint(input.token)
  const now = deps.now()
  const nowSec = Math.floor(now / 1000)

  let written!: FundraiserDoc
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, input.fid, actor)
    assertOpen(f)
    assertNotShared(f, 'немає спільної банки: гроші переходять між людьми')
    await assertJarFree(tx, deps, actor, input.jarId, activeJarId(f.id, input.jarId))
    const exists = f.methods.jars.some((j) => j.jarId === input.jarId)
    if (!exists && f.methods.jars.length >= LIMITS.jarsPerFundraiser) {
      throw fail('failed-precondition', `Не більше ${LIMITS.jarsPerFundraiser} банок на збір`)
    }
    const historyFrom = Math.max(f.startsAt, now - HISTORY_LIMIT_DAYS * 86_400_000)
    const since = input.mode === 'withHistory' ? Math.min(historyFrom, now) : now
    const previous = f.methods.jars.find((j) => j.jarId === input.jarId)
    const config: JarConfig = {
      jarId: input.jarId,
      title: jarTitle,
      pollMinutes: input.pollMinutes,
      since,
      error: null,
      sendId: jarSendId ?? previous?.sendId ?? null,
      // Повторне підключення (оновлення токена) не змінює вибір власника.
      show: previous?.show ?? 'hidden',
    }
    const active: ActiveJarDoc = {
      fid: f.id,
      ownerUid: f.ownerUid,
      jarId: input.jarId,
      tokenEnc,
      tokenId,
      pollMinutes: input.pollMinutes,
      nextPollAt: now,
      lastTxSec: nowSec,
      backfill: input.mode === 'withHistory' && since < now ? { fromSec: Math.floor(since / 1000), toSec: nowSec } : null,
      failCount: 0,
      errorFlagged: false,
      createdAt: now,
    }
    tx.set(deps.db.doc(`activeJars/${activeJarId(f.id, input.jarId)}`), active)
    const jars = exists ? f.methods.jars.map((j) => (j.jarId === input.jarId ? config : j)) : [...f.methods.jars, config]
    writeJournal(tx, deps, f, actor.uid, 'jar.add', input.jarId, `Підключено банку «${jarTitle}»`, {
      jarId: input.jarId,
      mode: input.mode,
      pollMinutes: input.pollMinutes,
    })
    written = writeFundraiser(tx, deps, { ...f, methods: { ...f.methods, jars } })
  })
  return { jarId: written.methods.jars.find((j) => j.jarId === input.jarId)?.jarId ?? input.jarId }
}

/**
 * Кому показувати посилання на поповнення банки. Для банок, доданих до появи цієї опції, `sendId`
 * підтягуємо з monobank за збереженим токеном (мережевий виклик - до транзакції).
 */
export async function setJarShow(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { fid, jarId, show } = parse(jarShowSchema, raw)

  let fetchedSendId: string | null = null
  if (show !== 'hidden') {
    const snap = await fundraiserRef(deps.db, fid).get()
    const owned = snap.exists ? (snap.data() as FundraiserDoc) : null
    // Токен чіпаємо лише для власника збору.
    if (owned && owned.ownerUid === actor.uid && owned.methods.jars.some((j) => j.jarId === jarId && !j.sendId)) {
      const active = await deps.db.doc(`activeJars/${activeJarId(fid, jarId)}`).get()
      if (active.exists) {
        try {
          const token = decryptSecret((active.data() as ActiveJarDoc).tokenEnc, deps.encKey())
          fetchedSendId = (await fetchJars(deps, token)).find((j) => j.id === jarId)?.sendId ?? null
        } catch (error) {
          throw monoToHttps(error)
        }
      }
    }
  }

  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, fid, actor)
    const jar = f.methods.jars.find((j) => j.jarId === jarId)
    if (!jar) throw fail('not-found', 'Банку не підключено')
    const sendId = jar.sendId ?? fetchedSendId
    if (show !== 'hidden' && !sendId) {
      throw fail('failed-precondition', 'monobank не повернув посилання на цю банку. Підключіть банку ще раз.')
    }
    const jars = f.methods.jars.map((j) => (j.jarId === jarId ? { ...j, sendId, show } : j))
    writeJournal(tx, deps, f, actor.uid, 'jar.show', jarId, `Посилання на банку «${jar.title}»: ${show}`, { jarId, show })
    writeFundraiser(tx, deps, { ...f, methods: { ...f.methods, jars } })
  })
  return { ok: true }
}

export async function removeJar(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { fid, jarId } = parse(jarRemoveSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, fid, actor)
    const jar = f.methods.jars.find((j) => j.jarId === jarId)
    if (!jar) throw fail('not-found', 'Банку не підключено')
    tx.delete(deps.db.doc(`activeJars/${activeJarId(f.id, jarId)}`))
    writeJournal(tx, deps, f, actor.uid, 'jar.remove', jarId, `Відключено банку «${jar.title}»`, { jarId })
    writeFundraiser(tx, deps, { ...f, methods: { ...f.methods, jars: f.methods.jars.filter((j) => j.jarId !== jarId) } })
  })
  return { ok: true }
}

// ---------- Опитування ----------

interface PollOutcome {
  imported: number
  incomeAmounts: number[]
}

function nextPollDelay(jar: ActiveJarDoc, deps: Deps): number {
  // Невеликий розкид, щоб банки одного токена не збігалися в часі.
  const jitter = 1 + (Math.random() - 0.5) * 0.1
  return deps.now() + Math.max(POLL_MIN_MINUTES, jar.pollMinutes || POLL_DEFAULT_MINUTES) * 60_000 * jitter
}

/** Імпортує транзакції в збір: створює bankItem + платіж/витрату зі станом «нерозібране». */
async function importItems(deps: Deps, jar: ActiveJarDoc, items: MonoTx[]): Promise<{ outcome: PollOutcome; fundraiser: FundraiserDoc | null }> {
  const outcome: PollOutcome = { imported: 0, incomeAmounts: [] }
  let latest: FundraiserDoc | null = null
  const sorted = [...items].sort((a, b) => a.time - b.time)

  for (let offset = 0; offset < sorted.length; offset += LIMITS.bankItemsPerTransaction) {
    const chunk = sorted.slice(offset, offset + LIMITS.bankItemsPerTransaction)
    const chunkOutcome = await deps.db.runTransaction(async (tx) => {
      const fSnap = await tx.get(fundraiserRef(deps.db, jar.fid))
      if (!fSnap.exists) return null
      const f = fSnap.data() as FundraiserDoc
      if (f.status !== 'active') return { f, imported: 0, incomes: [] as number[] }

      const refs = chunk.map((t) => deps.db.doc(`fundraisers/${jar.fid}/bankItems/${jar.jarId}_${t.id}`))
      const existing = await tx.getAll(...refs)

      let next: FundraiserDoc = { ...f, pending: f.pending ?? 0 }
      const incomes: number[] = []
      let imported = 0
      const now = deps.now()
      chunk.forEach((t, i) => {
        if (existing[i]?.exists) return
        if (!Number.isFinite(t.amount) || t.amount === 0 || !Number.isFinite(t.time)) return
        const itemId = `${jar.jarId}_${t.id}`
        const at = t.time * 1000
        const item: BankItemDoc = {
          id: itemId,
          ownerUid: f.ownerUid,
          jarId: jar.jarId,
          txId: t.id,
          amount: t.amount,
          time: at,
          description: t.description,
          comment: t.comment ?? '',
          paymentId: null,
          expenseId: null,
          createdAt: now,
        }
        const ref = refs[i]
        if (!ref) return
        if (t.amount > 0) {
          const pid = deps.db.collection(`fundraisers/${jar.fid}/payments`).doc().id
          const payment: PaymentDoc = {
            id: pid,
            ownerUid: f.ownerUid,
            amount: t.amount,
            method: 'jar',
            state: 'unconfirmed',
            donor: 'unknown',
            participant: null,
            note: [t.description, t.comment].filter(Boolean).join(' - ').slice(0, 500),
            bankItemId: itemId,
            receiptCode: null,
            paidAt: at,
            createdAt: now,
            updatedAt: now,
          }
          item.paymentId = pid
          tx.set(deps.db.doc(`fundraisers/${jar.fid}/payments/${pid}`), payment)
          next = {
            ...next,
            pending: next.pending + 1,
            totals: applyPayment(next.totals, payment, 1),
            recentPayments: upsertRecentPayment(next.recentPayments, toPaymentSummary(payment)),
          }
          incomes.push(payment.amount)
        } else {
          const eid = deps.db.collection(`fundraisers/${jar.fid}/expenses`).doc().id
          const expense: ExpenseDoc = {
            id: eid,
            ownerUid: f.ownerUid,
            title: t.description || 'Зняття з банки',
            description: t.comment ?? '',
            amount: Math.abs(t.amount),
            links: [],
            state: 'unconfirmed',
            bankItemId: itemId,
            spentAt: at,
            createdAt: now,
            updatedAt: now,
          }
          item.expenseId = eid
          tx.set(deps.db.doc(`fundraisers/${jar.fid}/expenses/${eid}`), expense)
          next = {
            ...next,
            pending: next.pending + 1,
            totals: applyExpense(next.totals, expense, 1),
            recentExpenses: upsertRecentExpense(next.recentExpenses, expenseEntry(expense)),
          }
        }
        tx.set(ref, item)
        imported++
      })

      if (imported === 0) return { f, imported: 0, incomes }
      applyAutoClose(tx, deps, next, jar.ownerUid)
      writeJournal(tx, deps, f, jar.ownerUid, 'bank.import', jar.jarId, `Імпорт з банки: ${imported} нових записів`, {
        jarId: jar.jarId,
        imported,
        income: incomes.reduce((a, b) => a + b, 0),
      })
      const written = writeFundraiser(tx, deps, next)
      return { f: written, imported, incomes }
    })
    if (!chunkOutcome) continue
    latest = chunkOutcome.f
    outcome.imported += chunkOutcome.imported
    outcome.incomeAmounts.push(...chunkOutcome.incomes)
  }
  return { outcome, fundraiser: latest }
}

function maxTime(items: MonoTx[], fallback: number): number {
  return items.reduce((acc, t) => (Number.isFinite(t.time) && t.time > acc ? t.time : acc), fallback)
}

/** Позначає помилку банки в налаштуваннях збору (щоб адмін побачив причину). */
async function flagJarError(deps: Deps, jar: ActiveJarDoc, error: JarConfig['error']): Promise<void> {
  try {
    await deps.db.runTransaction(async (tx) => {
      const snap = await tx.get(fundraiserRef(deps.db, jar.fid))
      if (!snap.exists) return
      const f = snap.data() as FundraiserDoc
      const jars = f.methods.jars.map((j) => (j.jarId === jar.jarId ? { ...j, error } : j))
      if (jars.every((j, i) => j.error === f.methods.jars[i]?.error)) return
      if (error) writeJournal(tx, deps, f, jar.ownerUid, 'jar.error', jar.jarId, `Помилка опитування банки (${error})`, { error })
      writeFundraiser(tx, deps, { ...f, methods: { ...f.methods, jars } })
    })
  } catch (e) {
    logger.error('flagJarError failed', { fid: jar.fid, error: String(e) })
  }
}

const flagError = (deps: Deps, jar: ActiveJarDoc, error: JarConfig['error']) =>
  jar.cid ? flagCollectionJarError(deps, jar, error) : flagJarError(deps, jar, error)

/** Опитує одну банку. Помилки не кидаються: стан зберігається в activeJars. */
export async function pollJar(deps: Deps, jar: ActiveJarDoc): Promise<PollOutcome> {
  const ref = deps.db.doc(`activeJars/${jarDocId(jar)}`)
  const empty: PollOutcome = { imported: 0, incomeAmounts: [] }
  const nowSec = Math.floor(deps.now() / 1000)

  // Давно не опитувана банка (пауза чи збій): вікно > 31 доби переводимо в покроковий імпорт.
  if (!jar.backfill && nowSec - (jar.lastTxSec - LIVE_OVERLAP_SEC) > MAX_RANGE_SEC) {
    const backfill = { fromSec: Math.max(0, jar.lastTxSec - LIVE_OVERLAP_SEC), toSec: nowSec }
    await ref.update({ backfill, lastTxSec: nowSec, nextPollAt: deps.now() }).catch(() => undefined)
    return empty
  }

  let items: MonoTx[]
  let window: { fromSec: number; toSec: number }
  try {
    const token = decryptSecret(jar.tokenEnc, deps.encKey())
    if (jar.backfill) {
      const toSec = jar.backfill.toSec
      window = { fromSec: Math.max(jar.backfill.fromSec, toSec - MAX_RANGE_SEC), toSec }
    } else {
      window = { fromSec: Math.max(0, jar.lastTxSec - LIVE_OVERLAP_SEC), toSec: nowSec }
    }
    items = await fetchStatement(deps, token, jar.jarId, window.fromSec, window.toSec)
  } catch (error) {
    await handlePollError(deps, jar, error)
    return empty
  }

  // Банка колекції: операції лишаються «нерозібраним» колекції, збори не змінюються.
  const { outcome, fundraiser } = jar.cid
    ? { outcome: await importCollectionItems(deps, jar, items), fundraiser: null }
    : await importItems(deps, jar, items)

  // Збір не активний: курсори не рухаємо, щоб після відновлення нічого не загубилось.
  // (imported > 0 означає, що збір був активним на момент імпорту, а зараз закрився автоматично.)
  if (fundraiser && fundraiser.status !== 'active' && outcome.imported === 0) {
    await ref.update({ nextPollAt: PAUSED_AT }).catch(() => undefined)
    return outcome
  }

  // Рух курсорів.
  const update: Partial<ActiveJarDoc> = { failCount: 0, nextPollAt: nextPollDelay(jar, deps) }
  if (jar.backfill) {
    const truncated = items.length >= STATEMENT_PAGE
    if (truncated) {
      // Відповідь обрізана: повторюємо з нижньою межею, зсунутою до найстаршого отриманого запису.
      const oldest = items.reduce((acc, t) => Math.min(acc, t.time), window.toSec)
      update.backfill = { fromSec: jar.backfill.fromSec, toSec: Math.max(jar.backfill.fromSec, oldest) }
      update.nextPollAt = deps.now() + 61_000
    } else if (window.fromSec <= jar.backfill.fromSec) {
      update.backfill = null
    } else {
      update.backfill = { fromSec: jar.backfill.fromSec, toSec: window.fromSec }
      update.nextPollAt = deps.now() + 61_000
    }
  } else {
    update.lastTxSec = maxTime(items, jar.lastTxSec)
  }
  try {
    await ref.update(update)
  } catch (error) {
    logger.warn('activeJars update failed (банку, ймовірно, видалено)', { fid: jar.fid, error: String(error) })
  }
  if (jar.errorFlagged) {
    await flagError(deps, jar, null)
    await ref.update({ errorFlagged: false }).catch(() => undefined)
  }

  if (fundraiser) {
    // Автозакриття під час імпорту: зупиняємо опитування решти банок збору.
    if (fundraiser.status !== 'active') await syncJarPolling(deps, fundraiser)
    await refreshCollections(deps, fundraiser)
    await notifyPayments(deps, fundraiser, outcome.incomeAmounts, 'bank')
  }
  return outcome
}

async function handlePollError(deps: Deps, jar: ActiveJarDoc, error: unknown): Promise<void> {
  const ref = deps.db.doc(`activeJars/${jarDocId(jar)}`)
  const now = deps.now()
  const failCount = jar.failCount + 1
  const status = error instanceof MonoError ? error.status : 0
  const update: Partial<ActiveJarDoc> = { failCount }

  if (status === 429) {
    update.failCount = jar.failCount
    update.nextPollAt = now + 90_000
  } else if (status === 401 || status === 403) {
    // Токен не прийнято: після кількох невдач зупиняємося і просимо адміна оновити токен.
    update.nextPollAt = failCount >= 3 ? PAUSED_AT : now + 5 * 60_000
    if (failCount >= 3 && !jar.errorFlagged) {
      update.errorFlagged = true
      await flagError(deps, jar, 'token')
    }
  } else {
    update.nextPollAt = now + Math.min(30, 2 ** failCount * 2) * 60_000
    if (failCount >= 5 && !jar.errorFlagged) {
      update.errorFlagged = true
      await flagError(deps, jar, 'unknown')
    }
  }
  logger.warn('poll failed', { fid: jar.fid, jarId: jar.jarId, status, failCount })
  await ref.update(update).catch(() => undefined)
}

/**
 * Один тік планувальника: бере банки, яким настав час, не більше однієї на токен
 * (ліміт monobank - 1 запит/60 с на токен), і опитує їх з обмеженою паралельністю.
 */
export async function pollDueJars(deps: Deps): Promise<{ polled: number; imported: number }> {
  const snap = await deps.db
    .collection('activeJars')
    .where('nextPollAt', '<=', deps.now())
    .orderBy('nextPollAt')
    .limit(LIMITS.pollBatch)
    .get()
  const picked = new Map<string, ActiveJarDoc>()
  for (const doc of snap.docs) {
    const jar = doc.data() as ActiveJarDoc
    if (!picked.has(jar.tokenId)) picked.set(jar.tokenId, jar)
  }
  const jars = [...picked.values()]
  let imported = 0
  for (let i = 0; i < jars.length; i += LIMITS.pollConcurrency) {
    const results = await Promise.allSettled(jars.slice(i, i + LIMITS.pollConcurrency).map((jar) => pollJar(deps, jar)))
    for (const result of results) {
      if (result.status === 'fulfilled') imported += result.value.imported
      else logger.error('pollJar crashed', { error: String(result.reason) })
    }
  }
  return { polled: jars.length, imported }
}
