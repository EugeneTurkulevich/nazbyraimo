import type { Transaction } from 'firebase-admin/firestore'
import {
  DAY,
  REPEAT_PAYMENT_REASON,
  applyPayment,
  formatUah,
  hasPriorPayment,
  periodIndexAt,
  periodStart,
  paymentInputSchema,
  paymentRejectSchema,
  paymentUpdateSchema,
  removeRecentPayment,
  resolveParticipant,
  toPaymentSummary,
  upsertRecentPayment,
  type Donor,
  type FundraiserDoc,
  type Participant,
  type PaymentDoc,
  type Recurring,
} from '@zbyraika/shared'
import {
  applyAutoClose,
  assertOpen,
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
import { notifyPayments } from './telegram'

export const paymentRef = (deps: Deps, fid: string, pid: string) => deps.db.doc(`fundraisers/${fid}/payments/${pid}`)

/** Визначає донора платежу: «невідомо» - без учасника; решта вимагає учасника. */
export function resolveDonor(
  f: Pick<FundraiserDoc, 'audience'>,
  input: { donor: Donor; participantKey?: string | null; participantName?: string | null },
): { donor: Donor; participant: Participant | null } {
  if (input.donor === 'unknown') return { donor: 'unknown', participant: null }
  const participant = resolveParticipant(f.audience, { key: input.participantKey, name: input.participantName })
  if (!participant) {
    throw fail('invalid-argument', f.audience ? 'Оберіть учасника зі списку' : 'Вкажіть імʼя')
  }
  return { donor: input.donor, participant }
}

/**
 * Публічний чек: лише сума й дата. Звʼязок зі збором - у серверному receiptLinks. Чек внеску на кілька
 * зборів (`link.parts`) відкриває участь в усіх зборах розподілу, а `fid`/`pid` вказують на першу частину.
 */
export function writeReceipt(
  tx: Transaction,
  deps: Deps,
  code: string,
  link: { fid: string; pid: string; amount: number; parts?: { fid: string; pid: string }[]; contributionId?: string },
): void {
  const createdAt = deps.now()
  const { amount, ...rest } = link
  tx.set(deps.db.doc(`receipts/${code}`), { amount, createdAt })
  tx.set(deps.db.doc(`receiptLinks/${code}`), { ...rest, createdAt })
}

export type RepeatScope = 'period' | 'collection'

/**
 * Чи вже є внесок від цього учасника: у звичайному зборі - будь-який, у періодичному - за період,
 * у який потрапляє дата платежу. Лише читає, тож придатна для перевірки кількох зборів підряд.
 */
export async function findRepeatScope(
  tx: Transaction,
  deps: Deps,
  f: FundraiserDoc,
  participant: Participant | null,
  paidAt: number,
  selfPid?: string,
): Promise<RepeatScope | null> {
  if (!participant) return null
  if (!f.recurring) return hasPriorPayment(f.totals, participant.key) ? 'collection' : null
  const index = periodIndexAt(f.recurring, paidAt)
  const from = index < 0 ? Number.NEGATIVE_INFINITY : periodStart(f.recurring, index)
  const to = index < 0 ? f.recurring.anchor : periodStart(f.recurring, index + 1)
  const snap = await tx.get(deps.db.collection(`fundraisers/${f.id}/payments`).where('participant.key', '==', participant.key))
  const found = snap.docs.some((doc) => {
    const payment = doc.data() as PaymentDoc
    return doc.id !== selfPid && payment.state !== 'rejected' && payment.paidAt >= from && payment.paidAt < to
  })
  return found ? 'period' : null
}

/**
 * Внесок від учасника, який уже вносив, потребує окремого підтвердження: це може бути помилкове
 * дублювання. Сервер відповідає failed-precondition з `details.reason`, клієнт перепитує й повторює
 * запит із `confirmRepeat: true`. Звичайний збір перевіряється за весь збір, періодичний - за період,
 * у який потрапляє дата платежу.
 */
async function assertNotRepeat(
  tx: Transaction,
  deps: Deps,
  f: FundraiserDoc,
  participant: Participant | null,
  paidAt: number,
  confirmed: boolean | undefined,
  selfPid?: string,
): Promise<boolean> {
  const scope = await findRepeatScope(tx, deps, f, participant, paidAt, selfPid)
  if (scope === null || !participant) return false
  if (!confirmed) {
    throw fail(
      'failed-precondition',
      `Від «${participant.name}» уже є внесок ${scope === 'period' ? 'за цей період' : 'у цьому зборі'}. Додати ще один?`,
      { reason: REPEAT_PAYMENT_REASON, scope, participantName: participant.name },
    )
  }
  return true
}

/** Періодичні збори не приймають приховані внески: матриця «людина × період» має бути чесною. */
export function assertDonorAllowed(f: FundraiserDoc, donor: Donor): void {
  if (f.recurring && donor === 'hidden') {
    throw fail('failed-precondition', 'У періодичних зборах приховані внески недоступні: оберіть «Відомий» або «Невідомий»')
  }
}

/**
 * Діапазон: внесок бажаний, а не обов'язковий, тому участь починається з періоду першого внеску
 * (інакше FIFO закрив би «старі» періоди, яких людина не мала платити).
 */
export function withRangeStart(f: FundraiserDoc, participant: Participant | null, paidAt: number): Recurring | null | undefined {
  const rec = f.recurring
  if (!rec || f.audience?.kind !== 'range' || !participant) return f.recurring
  if (rec.members[participant.key]?.since !== undefined || hasPriorPayment(f.totals, participant.key)) return rec
  const since = Math.max(0, periodIndexAt(rec, paidAt))
  return { ...rec, members: { ...rec.members, [participant.key]: { ...rec.members[participant.key], since } } }
}

/** Частину внеску на кілька зборів окремо не відхиляють: скасовується внесок цілком. */
export const CONTRIBUTION_PART_MESSAGE = 'Це частина внеску на кілька зборів. Скасуйте внесок цілком'

export async function addPayment(deps: Deps, actor: Actor, raw: unknown): Promise<{ pid: string; receiptCode: string }> {
  const input = parse(paymentInputSchema, raw)
  const now = deps.now()
  const paidAt = input.paidAt ?? now
  if (paidAt > now + DAY) throw fail('invalid-argument', 'Дата платежу в майбутньому')
  const pid = deps.db.collection(`fundraisers/${input.fid}/payments`).doc().id
  const receiptCode = deps.id('receipt')

  let written!: FundraiserDoc
  let closed = false
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, input.fid, actor)
    assertOpen(f)
    assertNotShared(f, 'внески передаються конкретній людині: відкрийте збір і натисніть «Передати гроші»')
    if (input.method === 'cash' && !f.methods.cash) throw fail('failed-precondition', 'Готівку вимкнено для цього збору')
    if (input.method === 'noncash' && !f.methods.noncash) throw fail('failed-precondition', 'Безготівку вимкнено для цього збору')
    const { donor, participant } = resolveDonor(f, input)
    assertDonorAllowed(f, donor)
    const confirmedRepeat = await assertNotRepeat(tx, deps, f, participant, paidAt, input.confirmRepeat)
    const payment: PaymentDoc = {
      id: pid,
      ownerUid: f.ownerUid,
      amount: input.amount,
      method: input.method,
      state: 'confirmed',
      donor,
      participant,
      note: input.note,
      bankItemId: null,
      receiptCode,
      paidAt,
      createdAt: now,
      updatedAt: now,
    }
    const next: FundraiserDoc = {
      ...f,
      totals: applyPayment(f.totals, payment, 1),
      recentPayments: upsertRecentPayment(f.recentPayments, toPaymentSummary(payment)),
      recurring: withRangeStart(f, participant, paidAt),
    }
    closed = applyAutoClose(tx, deps, next, actor.uid)
    tx.set(paymentRef(deps, f.id, pid), payment)
    writeReceipt(tx, deps, receiptCode, { fid: f.id, pid, amount: payment.amount })
    writeJournal(tx, deps, f, actor.uid, 'payment.add', pid, `Додано платіж ${formatUah(payment.amount)}`, {
      amount: payment.amount,
      method: payment.method,
      donor,
      participantKey: participant?.key ?? null,
      ...(confirmedRepeat ? { repeat: true } : {}),
    })
    written = writeFundraiser(tx, deps, next)
  })

  if (closed) await syncJarPolling(deps, written)
  await refreshCollections(deps, written)
  await notifyPayments(deps, written, [input.amount], 'manual')
  return { pid, receiptCode }
}

export async function updatePayment(deps: Deps, actor: Actor, raw: unknown): Promise<{ receiptCode: string | null }> {
  const { fid, pid, patch, confirmRepeat } = parse(paymentUpdateSchema, raw)
  const newReceiptCode = deps.id('receipt')
  let written!: FundraiserDoc
  let receiptCode: string | null = null

  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, fid, actor)
    assertNotShared(f, 'внески передаються конкретній людині: відкрийте збір і натисніть «Передати гроші»')
    const snap = await tx.get(paymentRef(deps, f.id, pid))
    if (!snap.exists) throw fail('not-found', 'Платіж не знайдено')
    const old = snap.data() as PaymentDoc
    if (old.state === 'rejected') throw fail('failed-precondition', 'Відхилений платіж не можна змінювати')

    let { donor, participant } = old
    const touchesDonor = patch.donor !== undefined || patch.participantKey !== undefined || patch.participantName !== undefined
    if (touchesDonor) {
      const wanted: Donor = patch.donor ?? (old.donor === 'unknown' ? 'known' : old.donor)
      ;({ donor, participant } = resolveDonor(f, {
        donor: wanted,
        participantKey: patch.participantKey ?? (f.audience ? old.participant?.key : null),
        participantName: patch.participantName ?? (f.audience ? null : old.participant?.name),
      }))
    }

    // Перепитуємо лише коли платіж привʼязується до іншого учасника, ніж досі.
    const rebinding = participant?.key !== old.participant?.key
    if (donor !== old.donor) assertDonorAllowed(f, donor)
    const confirmedRepeat = rebinding ? await assertNotRepeat(tx, deps, f, participant, old.paidAt, confirmRepeat, old.id) : false

    const confirming = patch.confirm === true && old.state === 'unconfirmed'
    const state = confirming ? 'confirmed' : old.state
    let code = old.receiptCode
    if (state === 'confirmed' && code === null) {
      code = newReceiptCode
      writeReceipt(tx, deps, code, { fid: f.id, pid, amount: old.amount })
    }
    receiptCode = code

    const payment: PaymentDoc = {
      ...old,
      donor,
      participant,
      state,
      note: patch.note ?? old.note,
      receiptCode: code,
      updatedAt: deps.now(),
    }
    const totals = applyPayment(applyPayment(f.totals, old, -1), payment, 1)
    tx.set(paymentRef(deps, f.id, pid), payment)
    writeJournal(
      tx,
      deps,
      f,
      actor.uid,
      'payment.update',
      pid,
      confirming ? `Платіж ${formatUah(old.amount)} підтверджено` : `Платіж ${formatUah(old.amount)} змінено`,
      { confirm: confirming, donor, participantKey: participant?.key ?? null, ...(confirmedRepeat ? { repeat: true } : {}) },
    )
    written = writeFundraiser(tx, deps, {
      ...f,
      totals,
      pending: confirming ? Math.max(0, (f.pending ?? 0) - 1) : (f.pending ?? 0),
      recentPayments: upsertRecentPayment(f.recentPayments, toPaymentSummary(payment)),
      recurring: rebinding ? withRangeStart(f, participant, old.paidAt) : f.recurring,
    })
  })

  await refreshCollections(deps, written)
  return { receiptCode }
}

export async function rejectPayment(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { fid, pid } = parse(paymentRejectSchema, raw)
  let written!: FundraiserDoc
  let closed = false
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, fid, actor)
    const snap = await tx.get(paymentRef(deps, f.id, pid))
    if (!snap.exists) throw fail('not-found', 'Платіж не знайдено')
    const old = snap.data() as PaymentDoc
    if (old.state === 'rejected') {
      written = f
      return
    }
    if (old.contributionId) throw fail('failed-precondition', CONTRIBUTION_PART_MESSAGE)
    const payment: PaymentDoc = { ...old, state: 'rejected', receiptCode: null, updatedAt: deps.now() }
    tx.set(paymentRef(deps, f.id, pid), payment)
    if (old.receiptCode) {
      tx.delete(deps.db.doc(`receipts/${old.receiptCode}`))
      tx.delete(deps.db.doc(`receiptLinks/${old.receiptCode}`))
    }
    writeJournal(tx, deps, f, actor.uid, 'payment.reject', pid, `Платіж ${formatUah(old.amount)} відхилено`, {
      amount: old.amount,
      method: old.method,
      wasState: old.state,
    })
    const next: FundraiserDoc = {
      ...f,
      totals: applyPayment(f.totals, old, -1),
      pending: old.state === 'unconfirmed' ? Math.max(0, (f.pending ?? 0) - 1) : (f.pending ?? 0),
      recentPayments: removeRecentPayment(f.recentPayments, pid),
    }
    closed = applyAutoClose(tx, deps, next, actor.uid)
    written = writeFundraiser(tx, deps, next)
  })
  if (closed) await syncJarPolling(deps, written)
  await refreshCollections(deps, written)
  return { ok: true }
}
