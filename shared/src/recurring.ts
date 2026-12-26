import { addPeriod, kyivParts } from './periods'
import { DAY } from './time'
import type { FundraiserDoc, PlanPeriod, Recurring, RecurringMember } from './types'

/** Скільки періодів уперед від поточного рахуємо внески «наперед» (щоб цикли були скінченні). */
const ADVANCE_LIMIT = 24

/** Усе, що потрібно розкладу: ті самі поля є і в адмін-документі, і в проєкції. */
export type Schedule = Pick<Recurring, 'period' | 'anchor' | 'until' | 'amounts' | 'members'>

/** Початок k-го періоду (0 - перший). Рахується від `anchor`, а не послідовно. */
export function periodStart(schedule: Pick<Schedule, 'period' | 'anchor'>, k: number): number {
  return addPeriod(schedule.anchor, schedule.period, k)
}

/**
 * Номер періоду, у якому лежить момент `ms`: найбільше k з початком не пізніше за `ms`.
 * До початку першого періоду - -1.
 */
export function periodIndexAt(schedule: Pick<Schedule, 'period' | 'anchor'>, ms: number): number {
  if (ms < schedule.anchor) return -1
  let k: number
  if (schedule.period.kind === 'month') {
    const a = kyivParts(schedule.anchor)
    const b = kyivParts(ms)
    k = (b.y - a.y) * 12 + (b.m - a.m)
  } else {
    k = Math.floor((ms - schedule.anchor) / (schedule.period.days * DAY))
  }
  // Оцінка може розійтися на одиницю (різна довжина місяців, літній час): доводимо до точного.
  while (k > 0 && periodStart(schedule, k) > ms) k--
  while (periodStart(schedule, k + 1) <= ms) k++
  return Math.max(0, k)
}

/** Останній період розкладу: той, що містить `until`; без кінця - нескінченність. */
export function lastPeriodIndex(schedule: Pick<Schedule, 'period' | 'anchor' | 'until'>): number {
  return schedule.until === null ? Number.POSITIVE_INFINITY : periodIndexAt(schedule, schedule.until)
}

/** Сума на людину за замовчуванням у періоді k (історія змін суми). */
export function amountAt(amounts: Schedule['amounts'], k: number): number {
  let amount = amounts[0]?.amount ?? 0
  for (const entry of amounts) if (entry.from <= k) amount = entry.amount
  return amount
}

/** Скільки учасник винен (або мав би внести) за період k; 0, якщо він у ньому не бере участі. */
export function dueFor(schedule: Schedule, key: string, k: number): number {
  if (k < 0 || k > lastPeriodIndex(schedule)) return 0
  const member: RecurringMember = schedule.members[key] ?? {}
  if (k < (member.since ?? 0) || k > (member.until ?? Number.POSITIVE_INFINITY)) return 0
  return member.amount ?? amountAt(schedule.amounts, k)
}

export type CellState =
  | 'paid' //     період закрито повністю
  | 'partial' //  закрито частково
  | 'pending' //  поточний період, ще не внесено (борг не прострочений)
  | 'overdue' //  завершений період без повного внеску
  | 'advance' //  майбутній період, уже закритий наперед
  | 'future' //   майбутній період, нічого не внесено
  | 'open' //     (діапазон) поточний період без внеску: бажаний, не обов'язковий
  | 'missed' //   (діапазон) завершений період без внеску: боргу немає
  | 'na' //       учасник у цьому періоді не бере участі

export interface Cell {
  state: CellState
  /** Скільки належало внести за період. */
  due: number
  /** Скільки з внесків людини припало на цей період (FIFO). */
  paid: number
}

export interface Ledger {
  /** Номер поточного періоду (-1, якщо перший ще не настав). */
  current: number
  /** Борг за завершені періоди (для діапазону завжди 0). */
  debt: number
  /** Не внесене за поточний період (не вважається боргом). */
  pending: number
  /** Внесене наперед понад усе, що належало до кінця поточного періоду. */
  advance: number
  cellAt: (k: number) => Cell
}

/**
 * Журнал внесків однієї людини. Внески закривають її найстаріші непогашені періоди по черзі (FIFO),
 * починаючи з періоду, з якого вона бере участь. `voluntary` - діапазон: внесок бажаний, а не
 * обов'язковий, тож неоплачені періоди не є боргом.
 */
export function buildLedger(schedule: Schedule, key: string, credit: number, now: number, voluntary = false): Ledger {
  const current = periodIndexAt(schedule, now)
  const member = schedule.members[key] ?? {}
  const first = member.since ?? 0
  const last = Math.min(lastPeriodIndex(schedule), member.until ?? Number.POSITIVE_INFINITY)
  const horizon = Math.min(last, Math.max(current, first) + ADVANCE_LIMIT)

  // before[i] - сума належного за періоди [first, first + i).
  const before: number[] = [0]
  for (let k = first; k <= horizon; k++) before.push((before[before.length - 1] ?? 0) + dueFor(schedule, key, k))

  const covered = (k: number): number => {
    const base = before[k - first] ?? 0
    return Math.max(0, Math.min(credit - base, dueFor(schedule, key, k)))
  }

  const cellAt = (k: number): Cell => {
    const due = dueFor(schedule, key, k)
    if (due === 0 || k < first || k > horizon) return { state: 'na', due: 0, paid: 0 }
    const paid = covered(k)
    let state: CellState
    if (paid >= due) state = k > current ? 'advance' : 'paid'
    else if (paid > 0) state = 'partial'
    else if (k > current) state = 'future'
    else if (k === current) state = voluntary ? 'open' : 'pending'
    else state = voluntary ? 'missed' : 'overdue'
    return { state, due, paid }
  }

  let debt = 0
  let pending = 0
  for (let k = first; k <= Math.min(current, horizon); k++) {
    const unpaid = dueFor(schedule, key, k) - covered(k)
    if (k < current) debt += unpaid
    else pending += unpaid
  }
  const dueThroughCurrent = before[Math.min(Math.max(current, first - 1) + 1, horizon + 1) - first] ?? 0
  return { current, debt: voluntary ? 0 : debt, pending, advance: Math.max(0, credit - dueThroughCurrent), cellAt }
}

/** Скільки періодів налічується між першим і поточним включно (для заголовків таблиці). */
export function visiblePeriods(current: number, count: number): number[] {
  const to = Math.max(current, 0)
  const from = Math.max(0, to - count + 1)
  return Array.from({ length: to - from + 1 }, (_, i) => from + i)
}

export type { PlanPeriod }

/**
 * Після зміни словника збору: новий учасник списку платить з поточного періоду (за минулі не платить),
 * а умови видалених учасників прибираються. Змінює `next.recurring` на місці.
 */
export function syncRecurringMembers(prev: Pick<FundraiserDoc, 'audience' | 'recurring'>, next: Pick<FundraiserDoc, 'audience' | 'recurring'>, now: number): void {
  if (!next.recurring || next.audience?.kind !== 'list') return
  const before = new Set(prev.audience?.kind === 'list' ? prev.audience.items.map((item) => item.key) : [])
  const keys = new Set(next.audience.items.map((item) => item.key))
  const current = periodIndexAt(next.recurring, now)
  const members = { ...next.recurring.members }
  for (const key of keys) {
    if (!before.has(key) && prev.recurring && current > 0) members[key] = { ...members[key], since: current }
  }
  for (const key of Object.keys(members)) if (!keys.has(key)) delete members[key]
  next.recurring = { ...next.recurring, members }
}
