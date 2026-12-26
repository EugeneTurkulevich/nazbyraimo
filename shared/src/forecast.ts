import { openOccurrences } from './plans'
import { buildLedger, dueFor, lastPeriodIndex, periodIndexAt, periodStart, type Schedule } from './recurring'
import type { Plan } from './types'

/** Планові витрати й внески далі за цей горизонт у прогноз не беремо. */
const HORIZON_MONTHS = 24
const MONTH_MS = 30 * 86_400_000

export interface ForecastInput {
  schedule: Schedule
  /** Учасники з обов'язковими внесками (словник `list`) і їхні внесені суми. */
  participants: { key: string; credit: number }[]
  plans: readonly Plan[]
  /** Баланс «на рахунку» зараз: зібране мінус витрати. */
  balance: number
  now: number
}

export interface Forecast {
  /** Найбільший провал балансу до кінця горизонту (0 - грошей вистачає). */
  shortfall: number
  /** Коли баланс уперше піде нижче нуля. */
  firstShortfallAt: number | null
  /**
   * Скільки кожному докинути на кожен період, щоб баланс не йшов нижче нуля в жодний момент.
   * Рахується за моментами, які ще можна виправити внесками (після завершення хоча б одного періоду);
   * null - провалу немає або жоден із них виправити нема чим.
   */
  suggestedExtra: number | null
}

interface Event {
  at: number
  /** Додатне - очікуваний внесок, від'ємне - планова витрата. */
  delta: number
}

/**
 * Прогноз «чи вистачить грошей на плани». Консервативний:
 * - внески за період вважаємо отриманими лише до його завершення, прострочені борги не враховуємо;
 * - планову витрату беремо за верхньою межею суми й за кінцем її вікна (до коли), а вже прострочену - зараз.
 * Лише для зборів, де внески обов'язкові (словник `list`): у діапазоні внесок бажаний, тож розрахувати нічого.
 */
export function forecast(input: ForecastInput): Forecast {
  const { schedule, participants, plans, balance, now } = input
  const current = periodIndexAt(schedule, now)
  const last = lastPeriodIndex(schedule)
  const horizonEnd = now + HORIZON_MONTHS * MONTH_MS

  // Періоди, внески яких ще можуть надійти: від поточного (або першого, якщо розклад не почався).
  const periods: { end: number; active: number; expected: number }[] = []
  for (let k = Math.max(current, 0); k <= last && periodStart(schedule, k) <= horizonEnd; k++) {
    const active = participants.filter((p) => dueFor(schedule, p.key, k) > 0).length
    const expected =
      k === current
        ? participants.reduce((sum, p) => sum + buildLedger(schedule, p.key, p.credit, now).pending, 0)
        : participants.reduce((sum, p) => sum + dueFor(schedule, p.key, k), 0)
    periods.push({ end: periodStart(schedule, k + 1), active, expected })
  }

  const events: Event[] = []
  for (const period of periods) if (period.expected > 0) events.push({ at: period.end, delta: period.expected })
  for (const plan of plans) {
    for (const occurrence of openOccurrences(plan, now)) {
      if (occurrence.from > horizonEnd) continue
      events.push({ at: Math.max(occurrence.to, now), delta: -plan.amount.max })
    }
  }
  // У той самий момент спершу надходження, потім витрати.
  events.sort((a, b) => a.at - b.at || b.delta - a.delta)

  let running = balance
  let shortfall = 0
  let firstShortfallAt: number | null = null
  let suggestedExtra: number | null = null
  for (const event of events) {
    running += event.delta
    if (running >= 0) continue
    firstShortfallAt ??= event.at
    shortfall = Math.max(shortfall, -running)
    // Скільки «людино-періодів» ще встигне надійти до цього моменту: кожен додатковий карбованець
    // на людину за період дає стільки ж у баланс.
    const capacity = periods.filter((p) => p.end <= event.at).reduce((sum, p) => sum + p.active, 0)
    if (capacity > 0) suggestedExtra = Math.max(suggestedExtra ?? 0, Math.ceil(-running / capacity))
  }

  return { shortfall, firstShortfallAt, suggestedExtra }
}
