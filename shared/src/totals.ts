import { dayKey } from './time'
import type {
  Donor,
  ExpenseEntry,
  Participant,
  PaymentMethod,
  PaymentState,
  PaymentSummary,
  Totals,
} from './types'

export function emptyTotals(): Totals {
  return {
    collected: 0,
    spent: 0,
    paymentsCount: 0,
    expensesCount: 0,
    anon: 0,
    byKey: {},
    daily: {},
    dailySpent: {},
  }
}

function cloneTotals(t: Totals): Totals {
  const byKey: Totals['byKey'] = {}
  for (const [key, value] of Object.entries(t.byKey)) byKey[key] = { ...value }
  return { ...t, byKey, daily: { ...t.daily }, dailySpent: { ...t.dailySpent } }
}

function bump(map: Record<string, number>, key: string, delta: number): void {
  const next = (map[key] ?? 0) + delta
  if (next === 0) delete map[key]
  else map[key] = next
}

export interface CountablePayment {
  amount: number
  state: PaymentState
  donor: Donor
  participant: Participant | null
  paidAt: number
}

export interface CountableExpense {
  amount: number
  state: 'confirmed' | 'unconfirmed' | 'rejected'
  spentAt: number
}

/** Відхилені платежі й витрати в підсумках не враховуються. */
export function isCounted(item: { state: string }): boolean {
  return item.state !== 'rejected'
}

/** Додає (`sign` = 1) або прибирає (`sign` = -1) внесок платежу. Повертає нову копію. */
export function applyPayment(totals: Totals, payment: CountablePayment, sign: 1 | -1): Totals {
  if (!isCounted(payment)) return totals
  const next = cloneTotals(totals)
  const delta = sign * payment.amount
  next.collected += delta
  next.paymentsCount += sign
  bump(next.daily, dayKey(payment.paidAt), delta)

  const identified = payment.donor !== 'unknown' && payment.participant !== null
  if (!identified || payment.participant === null) {
    next.anon += delta
    return next
  }

  const { key, name } = payment.participant
  const entry = next.byKey[key] ?? { name, shown: 0, hidden: 0 }
  entry.name = name
  if (payment.donor === 'known') {
    entry.shown += delta
  } else {
    entry.hidden += delta
    next.anon += delta
  }
  if (entry.shown <= 0 && entry.hidden <= 0) delete next.byKey[key]
  else next.byKey[key] = entry
  return next
}

export function applyExpense(totals: Totals, expense: CountableExpense, sign: 1 | -1): Totals {
  if (!isCounted(expense)) return totals
  const next = cloneTotals(totals)
  const delta = sign * expense.amount
  next.spent += delta
  next.expensesCount += sign
  bump(next.dailySpent, dayKey(expense.spentAt), delta)
  return next
}

/** Повний перерахунок із нуля. Використовується для ремонту й у тестах. */
export function recomputeTotals(payments: CountablePayment[], expenses: CountableExpense[]): Totals {
  let totals = emptyTotals()
  for (const payment of payments) totals = applyPayment(totals, payment, 1)
  for (const expense of expenses) totals = applyExpense(totals, expense, 1)
  return totals
}

// ---------- Списки «останнє» ----------

export const RECENT_PAYMENTS_MAX = 20
export const RECENT_EXPENSES_MAX = 50

export function toPaymentSummary(payment: {
  id: string
  paidAt: number
  amount: number
  donor: Donor
  participant: Participant | null
  method: PaymentMethod
}): PaymentSummary {
  return {
    id: payment.id,
    at: payment.paidAt,
    amount: payment.amount,
    donor: payment.donor,
    name: payment.participant?.name ?? null,
    method: payment.method,
  }
}

export function upsertRecentPayment(list: PaymentSummary[], summary: PaymentSummary): PaymentSummary[] {
  return [summary, ...list.filter((item) => item.id !== summary.id)]
    .sort((a, b) => b.at - a.at)
    .slice(0, RECENT_PAYMENTS_MAX)
}

export function removeRecentPayment(list: PaymentSummary[], id: string): PaymentSummary[] {
  return list.filter((item) => item.id !== id)
}

export function upsertRecentExpense(list: ExpenseEntry[], entry: ExpenseEntry): ExpenseEntry[] {
  return [entry, ...list.filter((item) => item.id !== entry.id)]
    .sort((a, b) => b.at - a.at)
    .slice(0, RECENT_EXPENSES_MAX)
}

export function removeRecentExpense(list: ExpenseEntry[], id: string): ExpenseEntry[] {
  return list.filter((item) => item.id !== id)
}

/** Причина помилки, коли внесок від учасника, який уже вносив, треба підтвердити окремо. */
export const REPEAT_PAYMENT_REASON = 'repeat-payment'

/**
 * Чи вже є внесок від цього учасника: для звичайного збору - за весь збір.
 * (Для періодичних зборів перевірка буде за поточний період, коли вони зʼявляться.)
 * Відхилені платежі в підсумках не враховуються, тож не рахуються й тут.
 */
export function hasPriorPayment(totals: Pick<Totals, 'byKey'>, key: string): boolean {
  const entry = totals.byKey[key]
  return entry !== undefined && entry.shown + entry.hidden > 0
}
