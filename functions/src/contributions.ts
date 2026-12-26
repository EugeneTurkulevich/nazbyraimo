import type { Transaction } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/https'
import {
  DAY,
  REPEAT_PAYMENT_REASON,
  applyPayment,
  contributionAddSchema,
  contributionRejectSchema,
  formatUah,
  removeRecentPayment,
  toPaymentSummary,
  upsertRecentPayment,
  type CollectionDoc,
  type ContributionDoc,
  type Donor,
  type FundraiserDoc,
  type Participant,
  type PaymentDoc,
  type PaymentMethod,
} from '@zbyraika/shared'
import {
  applyAutoClose,
  assertId,
  assertOpen,
  collectionRef,
  fail,
  loadOwnedFundraiser,
  parse,
  refreshCollections,
  writeFundraiser,
  writeJournal,
  type Actor,
  type Deps,
} from './core'
import { assertNotShared } from './shared-fund'
import { syncJarPolling } from './fundraisers'
import { assertDonorAllowed, findRepeatScope, paymentRef, resolveDonor, withRangeStart, writeReceipt, type RepeatScope } from './payments'
import { notifyPayments } from './telegram'

const contributionRef = (deps: Deps, id: string) => deps.db.doc(`contributions/${id}`)

/** Помилка перевірки частини повинна називати збір, інакше при десяти частинах незрозуміло, що виправляти. */
function inFundraiser<T>(f: Pick<FundraiserDoc, 'title'>, check: () => T): T {
  try {
    return check()
  } catch (error) {
    if (error instanceof HttpsError) throw fail(error.code, `«${f.title}»: ${error.message}`, error.details)
    throw error
  }
}

interface Prepared {
  f: FundraiserDoc
  amount: number
  pid: string
  donor: Donor
  participant: Participant | null
  repeat: boolean
}

export interface ContributionAddResult {
  id: string
  receiptCode: string
  /** Платежі-частини: fid → pid. */
  payments: Record<string, string>
}

/** Усе, що потрібно виконати в транзакції для одного внеску на кілька зборів. */
export interface ContributeArgs {
  id: string
  receiptCode: string
  method: PaymentMethod
  donor: Donor
  parts: { fid: string; amount: number; participantKey?: string | null; participantName?: string | null }[]
  note: string
  paidAt: number
  confirmRepeat?: boolean
  source: NonNullable<ContributionDoc['source']>
}

export interface ContributeResult {
  contribution: ContributionDoc
  written: FundraiserDoc[]
  closed: Set<string>
  /** Платежі-частини: fid → pid. */
  payments: Record<string, string>
}

/**
 * Тіло внеску на кілька зборів усередині відкритої транзакції: спершу всі читання й перевірки, потім усі
 * записи (Firestore не дозволяє читати після запису). Викликач може до цього прочитати свої документи,
 * а після - дописати свої (наприклад, позначити операцію банки розподіленою).
 */
export async function contributeInTx(tx: Transaction, deps: Deps, actor: Actor, args: ContributeArgs): Promise<ContributeResult> {
  const now = deps.now()
  const { id, receiptCode, paidAt } = args
  const total = args.parts.reduce((sum, part) => sum + part.amount, 0)

  // 1. Читання й перевірки.
  const prepared: Prepared[] = []
  const repeats: { fid: string; title: string; scope: RepeatScope; participantName: string }[] = []
  for (const part of args.parts) {
    const f = await loadOwnedFundraiser(tx, deps, part.fid, actor)
    assertNotShared(f, 'внески передаються конкретній людині: відкрийте збір і натисніть «Передати гроші»')
    const { donor, participant } = inFundraiser(f, () => {
      assertOpen(f)
      if (args.method === 'cash' && !f.methods.cash) throw fail('failed-precondition', 'Готівку вимкнено для цього збору')
      if (args.method === 'noncash' && !f.methods.noncash) throw fail('failed-precondition', 'Безготівку вимкнено для цього збору')
      const resolved = resolveDonor(f, { donor: args.donor, participantKey: part.participantKey, participantName: part.participantName })
      assertDonorAllowed(f, resolved.donor)
      return resolved
    })
    const scope = await findRepeatScope(tx, deps, f, participant, paidAt)
    if (scope !== null && participant) repeats.push({ fid: f.id, title: f.title, scope, participantName: participant.name })
    const pid = deps.db.collection(`fundraisers/${f.id}/payments`).doc().id
    prepared.push({ f, amount: part.amount, pid, donor, participant, repeat: scope !== null })
  }
  const firstRepeat = repeats[0]
  if (firstRepeat && !args.confirmRepeat) {
    throw fail(
      'failed-precondition',
      `У ${repeats.length === 1 ? `зборі «${firstRepeat.title}»` : `${repeats.length} зборах`} уже є внесок від цієї людини. Додати ще один?`,
      { reason: REPEAT_PAYMENT_REASON, scope: firstRepeat.scope, participantName: firstRepeat.participantName, repeats },
    )
  }

  // 2. Записи.
  const written: FundraiserDoc[] = []
  const closed = new Set<string>()
  const parts = prepared.map((p) => ({ fid: p.f.id, pid: p.pid, amount: p.amount, title: p.f.title }))
  for (const p of prepared) {
    const payment: PaymentDoc = {
      id: p.pid,
      ownerUid: p.f.ownerUid,
      amount: p.amount,
      method: args.method,
      state: 'confirmed',
      donor: p.donor,
      participant: p.participant,
      note: args.note,
      bankItemId: null,
      receiptCode,
      contributionId: id,
      paidAt,
      createdAt: now,
      updatedAt: now,
    }
    const next: FundraiserDoc = {
      ...p.f,
      totals: applyPayment(p.f.totals, payment, 1),
      recentPayments: upsertRecentPayment(p.f.recentPayments, toPaymentSummary(payment)),
      recurring: withRangeStart(p.f, p.participant, paidAt),
    }
    if (applyAutoClose(tx, deps, next, actor.uid)) closed.add(p.f.id)
    tx.set(paymentRef(deps, p.f.id, p.pid), payment)
    writeJournal(
      tx,
      deps,
      p.f,
      actor.uid,
      'payment.add',
      p.pid,
      `Додано платіж ${formatUah(p.amount)} (частина внеску ${formatUah(total)} на ${prepared.length} ${prepared.length === 1 ? 'збір' : 'збори'})`,
      {
        amount: p.amount,
        method: args.method,
        donor: p.donor,
        participantKey: p.participant?.key ?? null,
        contributionId: id,
        contributionAmount: total,
        ...(args.source.type === 'bank' ? { source: 'collection-jar' } : {}),
        ...(p.repeat ? { repeat: true } : {}),
      },
    )
    written.push(writeFundraiser(tx, deps, next))
  }

  const first = parts[0] as (typeof parts)[number]
  const contribution: ContributionDoc = {
    id,
    ownerUid: actor.uid,
    state: 'confirmed',
    amount: total,
    method: args.method,
    donor: args.donor,
    name: prepared.find((p) => p.participant)?.participant?.name ?? null,
    paidAt,
    note: args.note,
    receiptCode,
    parts,
    source: args.source,
    createdAt: now,
    updatedAt: now,
  }
  tx.set(contributionRef(deps, id), contribution)
  writeReceipt(tx, deps, receiptCode, {
    fid: first.fid,
    pid: first.pid,
    amount: total,
    parts: parts.map(({ fid, pid }) => ({ fid, pid })),
    contributionId: id,
  })
  return { contribution, written, closed, payments: Object.fromEntries(parts.map((p) => [p.fid, p.pid])) }
}

/** Після коміту: зупиняє опитування закритих зборів, оновлює картки колекцій, сповіщає в Telegram. */
export async function afterContribution(deps: Deps, result: ContributeResult): Promise<void> {
  const amounts = new Map(result.contribution.parts.map((part) => [part.fid, part.amount]))
  const source = result.contribution.source?.type === 'bank' ? 'bank' : 'manual'
  for (const f of result.written) {
    if (result.closed.has(f.id)) await syncJarPolling(deps, f)
    await refreshCollections(deps, f)
    await notifyPayments(deps, f, [amounts.get(f.id) ?? 0], source)
  }
}

/**
 * Один внесок людини, розкладений на кілька власних зборів. Кожна частина - звичайний платіж
 * свого збору (підсумки, періоди, прогноз і Telegram працюють без змін); обгортка `contributions/{id}`
 * тримає суму й розподіл, а один чек відкриває участь в усіх зборах розподілу.
 */
export async function addContribution(deps: Deps, actor: Actor, raw: unknown): Promise<ContributionAddResult> {
  const input = parse(contributionAddSchema, raw)
  const now = deps.now()
  const paidAt = input.paidAt ?? now
  if (paidAt > now + DAY) throw fail('invalid-argument', 'Дата платежу в майбутньому')
  for (const part of input.parts) assertId(part.fid, 'fundraiser')

  const id = deps.db.collection('contributions').doc().id
  const receiptCode = deps.id('receipt')
  let result!: ContributeResult
  await deps.db.runTransaction(async (tx) => {
    result = await contributeInTx(tx, deps, actor, {
      id,
      receiptCode,
      method: input.method,
      donor: input.donor,
      parts: input.parts,
      note: input.note,
      paidAt,
      confirmRepeat: input.confirmRepeat,
      source: { type: 'manual' },
    })
  })
  await afterContribution(deps, result)
  return { id, receiptCode, payments: result.payments }
}

/** Скасовує внесок цілком: усі частини відхиляються, чек видаляється. Окремо частину скасувати не можна. */
export async function rejectContribution(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { id } = parse(contributionRejectSchema, raw)
  let written: FundraiserDoc[] = []
  const closed = new Set<string>()
  await deps.db.runTransaction(async (tx) => {
    written = []
    closed.clear()
    const snap = await tx.get(contributionRef(deps, id))
    if (!snap.exists) throw fail('not-found', 'Внесок не знайдено')
    const contribution = snap.data() as ContributionDoc
    if (contribution.ownerUid !== actor.uid) throw fail('permission-denied', 'Це не ваш внесок')
    if (contribution.state === 'rejected') return

    const loaded: { f: FundraiserDoc; payment: PaymentDoc | null }[] = []
    for (const part of contribution.parts) {
      const f = await loadOwnedFundraiser(tx, deps, part.fid, actor)
      const paymentSnap = await tx.get(paymentRef(deps, part.fid, part.pid))
      loaded.push({ f, payment: paymentSnap.exists ? (paymentSnap.data() as PaymentDoc) : null })
    }
    // Розподіл операції банки колекції: після скасування операція знову «нерозібране».
    const source = contribution.source
    const bankItemRef = source?.type === 'bank' ? deps.db.doc(`collections/${source.cid}/bankItems/${source.itemId}`) : null
    const bankItemSnap = bankItemRef ? await tx.get(bankItemRef) : null
    const collectionSnap = source?.type === 'bank' ? await tx.get(collectionRef(deps.db, source.cid)) : null

    const now = deps.now()
    for (const { f, payment } of loaded) {
      if (!payment || payment.state === 'rejected') continue
      tx.set(paymentRef(deps, f.id, payment.id), { ...payment, state: 'rejected', receiptCode: null, updatedAt: now })
      writeJournal(tx, deps, f, actor.uid, 'payment.reject', payment.id, `Платіж ${formatUah(payment.amount)} відхилено (внесок скасовано цілком)`, {
        amount: payment.amount,
        method: payment.method,
        wasState: payment.state,
        contributionId: id,
      })
      const next: FundraiserDoc = {
        ...f,
        totals: applyPayment(f.totals, payment, -1),
        recentPayments: removeRecentPayment(f.recentPayments, payment.id),
      }
      if (applyAutoClose(tx, deps, next, actor.uid)) closed.add(f.id)
      written.push(writeFundraiser(tx, deps, next))
    }
    tx.delete(deps.db.doc(`receipts/${contribution.receiptCode}`))
    tx.delete(deps.db.doc(`receiptLinks/${contribution.receiptCode}`))
    tx.set(contributionRef(deps, id), { ...contribution, state: 'rejected', updatedAt: now })
    if (bankItemRef && bankItemSnap?.exists) {
      tx.update(bankItemRef, { state: 'unallocated', allocation: null, updatedAt: now })
      if (collectionSnap?.exists) {
        tx.update(collectionRef(deps.db, source?.type === 'bank' ? source.cid : ''), { pending: ((collectionSnap.data() as CollectionDoc).pending ?? 0) + 1 })
      }
    }
  })

  for (const f of written) {
    if (closed.has(f.id)) await syncJarPolling(deps, f)
    await refreshCollections(deps, f)
  }
  return { ok: true }
}
