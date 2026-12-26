import { describe, expect, it } from 'vitest'
import { fromKyiv } from './periods'
import { closeNextOccurrence, isPlanFinished, occurrenceWindow, openOccurrences, planReserve } from './plans'
import type { Plan } from './types'

const at = (y: number, m: number, d: number, h = 0) => fromKyiv({ y, m, d, h, mi: 0, s: 0 })

function plan(overrides: Partial<Plan> = {}): Plan {
  return {
    id: 'p1',
    description: 'Шини',
    amount: { min: 5_000, max: 8_000 },
    window: { from: at(2026, 1, 1), to: at(2026, 1, 5, 23) },
    repeat: null,
    closed: 0,
    ...overrides,
  }
}

describe('план без повторень', () => {
  it('до початку вікна він лише «попереду» і в запас не входить', () => {
    const now = at(2025, 12, 20)
    expect(openOccurrences(plan(), now).map((o) => o.state)).toEqual(['upcoming'])
    expect(planReserve([plan()], now)).toBe(0)
  })

  it('з початку вікна - повністю, за верхньою межею суми', () => {
    const now = at(2026, 1, 1)
    expect(openOccurrences(plan(), now).map((o) => o.state)).toEqual(['due'])
    expect(planReserve([plan()], now)).toBe(8_000)
  })

  it('після кінця вікна лишається в запасі як прострочений, доки не закритий', () => {
    const now = at(2026, 2, 1)
    expect(openOccurrences(plan(), now).map((o) => o.state)).toEqual(['overdue'])
    expect(planReserve([plan()], now)).toBe(8_000)
  })

  it('закритий (виконаний) план у запас не входить і вважається завершеним', () => {
    const done = plan({ closed: 1 })
    expect(openOccurrences(done, at(2026, 1, 3))).toEqual([])
    expect(planReserve([done], at(2026, 1, 3))).toBe(0)
    expect(isPlanFinished(done)).toBe(true)
    expect(isPlanFinished(plan())).toBe(false)
  })

  it('фіксована сума: нижня й верхня межі збігаються', () => {
    expect(planReserve([plan({ amount: { min: 3_000, max: 3_000 } })], at(2026, 1, 2))).toBe(3_000)
  })
})

describe('повторюваний план', () => {
  const monthly = (overrides: Partial<Plan> = {}) => plan({ repeat: { period: { kind: 'month' }, until: null }, ...overrides })

  it('кожне повторення має власне вікно', () => {
    expect(occurrenceWindow(monthly(), 0)).toEqual({ from: at(2026, 1, 1), to: at(2026, 1, 5, 23) })
    expect(occurrenceWindow(monthly(), 2)).toEqual({ from: at(2026, 3, 1), to: at(2026, 3, 5, 23) })
  })

  it('незакриті минулі повторення накопичуються в запасі, майбутнє - ні', () => {
    // 3 березня: січень і лютий прострочені, березень триває, квітень попереду.
    const now = at(2026, 3, 3)
    expect(openOccurrences(monthly(), now).map((o) => o.state)).toEqual(['overdue', 'overdue', 'due', 'upcoming'])
    expect(planReserve([monthly()], now)).toBe(3 * 8_000)
  })

  it('закриті по черзі (FIFO): виконали січень і лютий - лишився березень', () => {
    const now = at(2026, 3, 3)
    expect(planReserve([monthly({ closed: 2 })], now)).toBe(8_000)
    expect(openOccurrences(monthly({ closed: 2 }), now)[0]?.index).toBe(2)
  })

  it('повторення закінчуються на `until`', () => {
    const limited = monthly({ repeat: { period: { kind: 'month' }, until: at(2026, 2, 15) } })
    expect(occurrenceWindow(limited, 1)).not.toBeNull()
    expect(occurrenceWindow(limited, 2)).toBeNull()
    expect(planReserve([limited], at(2026, 6, 1))).toBe(2 * 8_000)
    expect(isPlanFinished({ ...limited, closed: 2 })).toBe(true)
    expect(isPlanFinished({ ...limited, closed: 1 })).toBe(false)
  })

  it('кількість днів: кожні 14 днів', () => {
    const biweekly = plan({ repeat: { period: { kind: 'days', days: 14 }, until: null } })
    expect(occurrenceWindow(biweekly, 1)?.from).toBe(at(2026, 1, 15))
    // 20 січня: перше повторення (1-5) прострочене, друге (15-19) прострочене, третє (29 січня) попереду.
    expect(openOccurrences(biweekly, at(2026, 1, 20)).map((o) => o.state)).toEqual(['overdue', 'overdue', 'upcoming'])
  })

  it('безкінечна давня історія не зависає: перебір обмежено', () => {
    const daily = plan({ window: { from: at(2000, 1, 1), to: at(2000, 1, 1, 12) }, repeat: { period: { kind: 'days', days: 1 }, until: null } })
    const started = performance.now()
    expect(openOccurrences(daily, at(2026, 1, 1)).length).toBeLessThanOrEqual(240)
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})

describe('closeNextOccurrence', () => {
  it('збільшує лічильник закритих, а завершений план не чіпає', () => {
    expect(closeNextOccurrence(plan()).closed).toBe(1)
    const done = plan({ closed: 1 })
    expect(closeNextOccurrence(done)).toBe(done)
  })

  it('повторюваний план можна закривати по одному повторенню', () => {
    const monthly = plan({ repeat: { period: { kind: 'month' }, until: null } })
    expect(closeNextOccurrence(closeNextOccurrence(monthly)).closed).toBe(2)
  })
})

describe('planReserve', () => {
  it('сума по всіх планах', () => {
    const now = at(2026, 1, 3)
    expect(planReserve([plan(), plan({ id: 'p2', amount: { min: 1_000, max: 2_000 } })], now)).toBe(10_000)
    expect(planReserve([], now)).toBe(0)
  })
})
