import { audienceItems } from './audience'
import type { FundraiserDoc, SharedEntry, SharedRow, SharedState, SharedView, Target } from './types'

/**
 * Спільний збір товариства (`docs/ARCHITECTURE.md`, розділ 21): збір покриття витрат на товаристві без одного отримувача.
 * Кожна витрата має платника й поділ, кожна передача грошей - відправника й отримувача; усе це рахується тут, а борги між
 * людьми ведуться у спільному балансі товариства. Чисті функції без доступу до бази.
 */

export const emptyShared = (): SharedState => ({ positions: {}, expenses: 0, transfers: 0 })

/** Збір на товаристві стає спільним лише в режимі покриття витрат (без запасу під плани: він передбачає загальну касу). */
export const isSharedMode = (target: Pick<Target, 'mode'>): boolean => target.mode === 'cover_expenses'

export const isSharedFund = (f: Pick<FundraiserDoc, 'shared'>): boolean => f.shared != null

/** Позиція людини: > 0 - групі винні їй, < 0 - вона має ще передати. */
export const balanceOf = (entry: SharedEntry): number => entry.spent - entry.share + entry.sent - entry.received

/** Скільки ще треба передати, щоб усі розрахувались: сума всіх від'ємних позицій. Сума всіх позицій завжди нуль. */
export const sharedNeed = (state: SharedState): number => Object.values(state.positions).reduce((sum, entry) => sum + Math.max(0, -balanceOf(entry)), 0)

export const sharedSpent = (state: SharedState): number => Object.values(state.positions).reduce((sum, entry) => sum + entry.spent, 0)

export interface SharedDelta {
  key: string
  /** Нік на момент запису (позиція пам'ятає останній). */
  name: string
  spent?: number
  share?: number
  sent?: number
  received?: number
}

/** Застосовує зміни до станів позицій; не змінює вхід. */
export function applyShared(state: SharedState, deltas: SharedDelta[], counts: { expenses?: number; transfers?: number } = {}): SharedState {
  const positions: Record<string, SharedEntry> = { ...state.positions }
  for (const delta of deltas) {
    const current = positions[delta.key] ?? { name: delta.name, spent: 0, share: 0, sent: 0, received: 0 }
    positions[delta.key] = {
      name: delta.name,
      spent: current.spent + (delta.spent ?? 0),
      share: current.share + (delta.share ?? 0),
      sent: current.sent + (delta.sent ?? 0),
      received: current.received + (delta.received ?? 0),
    }
  }
  return { positions, expenses: Math.max(0, state.expenses + (counts.expenses ?? 0)), transfers: Math.max(0, state.transfers + (counts.transfers ?? 0)) }
}

/** Витрата: платник заплатив усю суму, кожен із поділу «має» свою частку. `sign: -1` скасовує витрату. */
export function expenseDeltas(payer: { key: string; name: string }, total: number, shares: Record<string, number>, nameOf: (key: string) => string, sign: 1 | -1 = 1): SharedDelta[] {
  return [{ key: payer.key, name: payer.name, spent: sign * total }, ...Object.entries(shares).map(([key, amount]): SharedDelta => ({ key, name: nameOf(key), share: sign * amount }))]
}

/** Передача грошей: відправник «сплатив», отримувач «отримав». `sign: -1` скасовує. */
export function transferDeltas(from: { key: string; name: string }, to: { key: string; name: string }, amount: number, sign: 1 | -1 = 1): SharedDelta[] {
  return [
    { key: from.key, name: from.name, sent: sign * amount },
    { key: to.key, name: to.name, received: sign * amount },
  ]
}

/**
 * Збір зі свіжим станом: підсумки виводяться зі стану, тож усе, що читає `totals` (прогрес, «потрібно докинути»,
 * картки), працює без змін. «Зібране» тут - витрачене мінус те, що ще треба передати.
 */
export function withSharedState(f: FundraiserDoc, state: SharedState): FundraiserDoc {
  const spent = sharedSpent(state)
  return { ...f, shared: state, totals: { ...f.totals, spent, collected: spent - sharedNeed(state), expensesCount: state.expenses, paymentsCount: state.transfers } }
}

/** Рядки для екрана: усі позиції складу збору (навіть без руху) і ті, хто вийшов, але має ненульову позицію. */
export function sharedRows(f: Pick<FundraiserDoc, 'shared' | 'audience'>): SharedRow[] {
  const state = f.shared ?? emptyShared()
  const names = new Map((f.audience?.kind === 'list' ? audienceItems(f.audience) : []).map((item) => [item.key, item.name]))
  const keys = new Set([...names.keys(), ...Object.keys(state.positions)])
  const rows: SharedRow[] = []
  for (const key of keys) {
    const entry = state.positions[key]
    const name = names.get(key) ?? entry?.name ?? '?'
    // Хто вийшов зі складу й розрахувався, у списку не потрібен.
    if (!names.has(key) && entry && balanceOf(entry) === 0 && entry.spent === 0 && entry.share === 0) continue
    rows.push({ key, name, spent: entry?.spent ?? 0, share: entry?.share ?? 0, balance: entry ? balanceOf(entry) : 0 })
  }
  return rows.sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name, 'uk'))
}

export function buildSharedView(f: Pick<FundraiserDoc, 'shared' | 'audience' | 'societyId'>): SharedView | null {
  if (!f.shared) return null
  return { sid: f.societyId ?? '', rows: sharedRows(f), need: sharedNeed(f.shared), expenses: f.shared.expenses, transfers: f.shared.transfers }
}
