import { addPeriod } from './periods'
import type { Plan } from './types'

/** Скільки планів може бути в одному зборі. */
export const MAX_PLANS = 50

/** Захист від нескінченного перебору повторень (наприклад, щоденний план без закриття роками). */
const MAX_OCCURRENCES = 240

export type OccurrenceState = 'upcoming' | 'due' | 'overdue'

export interface Occurrence {
  /** Номер повторення (0 - перше). */
  index: number
  from: number
  to: number
  state: OccurrenceState
}

/** Вікно k-го повторення; null, якщо повторення немає (немає повторів або початок пізніше за `until`). */
export function occurrenceWindow(plan: Pick<Plan, 'window' | 'repeat'>, k: number): { from: number; to: number } | null {
  if (k < 0) return null
  if (!plan.repeat) return k === 0 ? plan.window : null
  const from = addPeriod(plan.window.from, plan.repeat.period, k)
  if (plan.repeat.until !== null && from > plan.repeat.until) return null
  return { from, to: addPeriod(plan.window.to, plan.repeat.period, k) }
}

/**
 * Незакриті повторення, що вже почались (`due` усередині вікна, `overdue` після нього), і найближче
 * майбутнє (`upcoming`). Закриті повторення (`plan.closed` перших) пропускаються.
 */
export function openOccurrences(plan: Plan, now: number): Occurrence[] {
  const out: Occurrence[] = []
  for (let k = plan.closed; k < plan.closed + MAX_OCCURRENCES; k++) {
    const window = occurrenceWindow(plan, k)
    if (!window) break
    if (now < window.from) {
      out.push({ index: k, ...window, state: 'upcoming' })
      break
    }
    out.push({ index: k, ...window, state: now <= window.to ? 'due' : 'overdue' })
  }
  return out
}

/** Чи немає в плані більше незакритих повторень (виконано все, що було заплановано). */
export function isPlanFinished(plan: Plan): boolean {
  return occurrenceWindow(plan, plan.closed) === null
}

/** Закрити (позначити виконаним) найстаріше незакрите повторення. */
export function closeNextOccurrence(plan: Plan): Plan {
  return isPlanFinished(plan) ? plan : { ...plan, closed: plan.closed + 1 }
}

/**
 * Запас, який треба мати на рахунку під плани, зараз.
 * Повторення входить у запас повністю з початку свого вікна і лишається там, доки його не закрито
 * (навіть якщо вікно минуло). Береться верхня межа суми: вихід у мінус вкрай небажаний.
 * Майбутні повторення в запас не входять.
 */
export function planReserve(plans: readonly Plan[], now: number): number {
  let reserve = 0
  for (const plan of plans) {
    for (const occurrence of openOccurrences(plan, now)) {
      if (occurrence.state !== 'upcoming') reserve += plan.amount.max
    }
  }
  return reserve
}
