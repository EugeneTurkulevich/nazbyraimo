import {
  applyShared,
  emptyShared,
  expenseDeltas,
  isSharedFund,
  removeRecentExpense,
  transferDeltas,
  upsertRecentExpense,
  withSharedState,
  type ExpenseEntry,
  type FundraiserDoc,
  type PurchaseDoc,
  type SettlementDoc,
  type SocietyDoc,
} from '@zbyraika/shared'
import { fail } from './core'

/**
 * Спільний збір товариства (`docs/ARCHITECTURE.md`, розділ 21): витрати мають платника й поділ, передачі грошей -
 * відправника й отримувача. Борги між людьми ведуться у спільному балансі товариства (`society-balance.ts`), а тут
 * збору дописується його власний стан: позиції кожного, підсумки, останні витрати.
 */

const nickIn = (society: SocietyDoc) => (key: string): string => society.slots.find((slot) => slot.key === key)?.nick ?? '?'

/** Старі потоки (внески власнику, банки, колекції) у спільному зборі не діють: гроші тут переходять між людьми. */
export function assertNotShared(f: Pick<FundraiserDoc, 'shared'>, what: string): void {
  if (isSharedFund(f)) throw fail('failed-precondition', `У спільному зборі товариства ${what}`)
}

/**
 * Спільний збір цього товариства, на який посилається витрата чи передача. Для нових записів збір має бути діючим;
 * завершений чи заблокований - лише для читання.
 */
export function findSharedFund(funds: FundraiserDoc[], society: Pick<SocietyDoc, 'id'>, fid: string, opts: { active: boolean }): FundraiserDoc {
  const f = funds.find((candidate) => candidate.id === fid)
  if (!f || f.societyId !== society.id || !isSharedFund(f)) throw fail('failed-precondition', 'Це не спільний збір цього товариства')
  if (opts.active) {
    if (f.status === 'completed') throw fail('failed-precondition', 'Збір завершено. Відновіть його, щоб вносити зміни')
    if (f.status === 'blocked' || f.status === 'deleted') throw fail('failed-precondition', 'Збір недоступний')
  }
  return f
}

type ExpenseSource = Pick<PurchaseDoc, 'id' | 'title' | 'payerKey' | 'total' | 'shares' | 'paidAt'>

/** Збір після витрати (`sign: 1`) чи її скасування (`sign: -1`). */
export function sharedWithExpense(f: FundraiserDoc, society: SocietyDoc, purchase: ExpenseSource, sign: 1 | -1): FundraiserDoc {
  const nameOf = nickIn(society)
  const payer = { key: purchase.payerKey, name: nameOf(purchase.payerKey) }
  const state = applyShared(f.shared ?? emptyShared(), expenseDeltas(payer, purchase.total, purchase.shares, nameOf, sign), { expenses: sign })
  const next = withSharedState(f, state)
  const entry: ExpenseEntry = { id: purchase.id, title: purchase.title, description: '', amount: purchase.total, links: [], at: purchase.paidAt, state: 'confirmed', by: payer.name, payerKey: payer.key }
  return { ...next, recentExpenses: sign === 1 ? upsertRecentExpense(next.recentExpenses, entry) : removeRecentExpense(next.recentExpenses, purchase.id) }
}

/** Збір після передачі грошей (`sign: 1`) чи її скасування (`sign: -1`). */
export function sharedWithTransfer(f: FundraiserDoc, society: SocietyDoc, st: Pick<SettlementDoc, 'from' | 'to' | 'amount'>, sign: 1 | -1 = 1): FundraiserDoc {
  const nameOf = nickIn(society)
  const state = applyShared(f.shared ?? emptyShared(), transferDeltas({ key: st.from, name: nameOf(st.from) }, { key: st.to, name: nameOf(st.to) }, st.amount, sign), { transfers: sign })
  return withSharedState(f, state)
}
