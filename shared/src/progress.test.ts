import { describe, expect, it } from 'vitest'
import { buildTimeline, counterState, coverNeed, coverZone, isCoverMode, isNetMode, isTargetReached, progressAmount, reserveOf, shareHint, shouldAutoClose, wholeDays } from './progress'
import { makeFundraiser } from './fixtures'
import { emptyTotals } from './totals'
import { DAY } from './time'

const totals = (collected: number, spent: number) => ({ ...emptyTotals(), collected, spent })

describe('progressAmount', () => {
  it('fixed: витрати не впливають (збирали 1000, витратили 200 → 1000)', () => {
    const f = makeFundraiser({ totals: totals(1000_00, 200_00), target: { amount: 1000_00, mode: 'fixed', onReach: 'continue' } })
    expect(progressAmount(f)).toBe(1000_00)
    expect(isTargetReached(f)).toBe(true)
  })

  it('minus_expenses: збирали 1000, витратили 200 → 800', () => {
    const f = makeFundraiser({ totals: totals(1000_00, 200_00), target: { amount: 1000_00, mode: 'minus_expenses', onReach: 'continue' } })
    expect(progressAmount(f)).toBe(800_00)
    expect(isTargetReached(f)).toBe(false)
  })

  it('cover_expenses: баланс може бути від’ємним (витратили 900, зібрали 600 → −300)', () => {
    const f = makeFundraiser({ totals: totals(600_00, 900_00), target: { amount: null, mode: 'cover_expenses', onReach: 'continue' } })
    expect(progressAmount(f)).toBe(-300_00)
    expect(isTargetReached(f)).toBe(false)
  })

  it('без цілі ніколи не «досягнуто»', () => {
    const f = makeFundraiser({ totals: totals(10_00, 0), target: { amount: null, mode: 'fixed', onReach: 'autoclose' } })
    expect(isTargetReached(f)).toBe(false)
  })
})

describe('cover_expenses', () => {
  it('потреба: витрати мінус зібране, не менше нуля', () => {
    expect(coverNeed(totals(600_00, 900_00))).toBe(300_00)
    expect(coverNeed(totals(900_00, 900_00))).toBe(0)
    expect(coverNeed(totals(1000_00, 900_00))).toBe(0)
  })

  it('режими «на рахунку» і режими покриття', () => {
    expect(isNetMode('cover_expenses')).toBe(true)
    expect(isNetMode('cover_reserve')).toBe(true)
    expect(isNetMode('minus_expenses')).toBe(true)
    expect(isNetMode('fixed')).toBe(false)
    expect(isCoverMode('cover_reserve')).toBe(true)
    expect(isCoverMode('minus_expenses')).toBe(false)
  })

  it('потреба із запасом: витрати + запас − зібране', () => {
    expect(coverNeed(totals(600_00, 900_00), 200_00)).toBe(500_00)
    expect(coverNeed(totals(1200_00, 900_00), 200_00)).toBe(0)
    expect(coverNeed(totals(1000_00, 900_00), 200_00)).toBe(100_00)
  })

  it('зони балансу: нижче нуля, нижче запасу, не нижче запасу', () => {
    expect(coverZone(-1, 200_00)).toBe('negative')
    expect(coverZone(0, 200_00)).toBe('below_reserve')
    expect(coverZone(199_99, 200_00)).toBe('below_reserve')
    expect(coverZone(200_00, 200_00)).toBe('ok')
    expect(coverZone(0, 0)).toBe('ok')
  })

  it('запас рахується лише в режимі cover_reserve, і лише з планів, що вже почались', () => {
    const plans = [{ id: 'p', description: 'x', amount: { min: 100, max: 300 }, window: { from: 1_000, to: 2_000 }, repeat: null, closed: 0 }]
    const target = (mode: 'cover_expenses' | 'cover_reserve') => ({ amount: null, mode, onReach: 'continue' as const })
    expect(reserveOf({ target: target('cover_reserve'), plans }, 1_500)).toBe(300)
    expect(reserveOf({ target: target('cover_reserve'), plans }, 500)).toBe(0)
    expect(reserveOf({ target: target('cover_expenses'), plans }, 1_500)).toBe(0)
    expect(reserveOf({ target: target('cover_reserve') }, 1_500)).toBe(0)
  })

  it('орієнтир частки округлюється вгору й мовчить без потреби чи словника', () => {
    expect(shareHint(300_00, 4)).toBe(75_00)
    expect(shareHint(10_00, 3)).toBe(334)
    expect(shareHint(0, 4)).toBeNull()
    expect(shareHint(300_00, 0)).toBeNull()
  })

  it('збір ніколи не закривається сам, навіть коли все покрито', () => {
    const f = makeFundraiser({ totals: totals(900_00, 900_00), target: { amount: null, mode: 'cover_expenses', onReach: 'autoclose' } })
    expect(shouldAutoClose(f)).toBe(false)
  })

  it('динаміка: наростаючий баланс (внески мінус витрати), і йде нижче нуля', () => {
    const t = { daily: { '2026-10-01': 100 }, dailySpent: { '2026-10-02': 300 } }
    expect(buildTimeline(t, 'cover_expenses')).toEqual([
      { d: '2026-10-01', c: 100 },
      { d: '2026-10-02', c: -200 },
    ])
  })
})

describe('shouldAutoClose', () => {
  const reached = totals(100_00, 0)
  it('закриває активний збір з autoclose при досягненні цілі', () => {
    expect(shouldAutoClose(makeFundraiser({ totals: reached, target: { amount: 100_00, mode: 'fixed', onReach: 'autoclose' } }))).toBe(true)
  })
  it('не закриває при onReach=continue', () => {
    expect(shouldAutoClose(makeFundraiser({ totals: reached, target: { amount: 100_00, mode: 'fixed', onReach: 'continue' } }))).toBe(false)
  })
  it('не чіпає вже завершений збір', () => {
    expect(
      shouldAutoClose(makeFundraiser({ status: 'completed', totals: reached, target: { amount: 100_00, mode: 'fixed', onReach: 'autoclose' } })),
    ).toBe(false)
  })
})

describe('counterState', () => {
  const base = { status: 'active' as const, startsAt: 1_000 * DAY, deadlineAt: 1_010 * DAY, completedAt: null }
  it('до старту', () => expect(counterState(base, 990 * DAY)).toEqual({ kind: 'upcoming', ms: 10 * DAY }))
  it('до дедлайну', () => expect(counterState(base, 1_005 * DAY)).toEqual({ kind: 'left', ms: 5 * DAY }))
  it('прострочено на', () => expect(counterState(base, 1_012 * DAY)).toEqual({ kind: 'overdue', ms: 2 * DAY }))
  it('без дедлайну - триває', () =>
    expect(counterState({ ...base, deadlineAt: null }, 1_003 * DAY)).toEqual({ kind: 'open', ms: 3 * DAY }))
  it('завершений - лічильник зупинено на completedAt', () => {
    const done = { ...base, status: 'completed' as const, completedAt: 1_004 * DAY }
    expect(counterState(done, 2_000 * DAY)).toEqual({ kind: 'completed', ms: 4 * DAY })
    expect(counterState(done, 5_000 * DAY)).toEqual({ kind: 'completed', ms: 4 * DAY })
  })
  it('wholeDays округлює вгору', () => expect(wholeDays(DAY + 1)).toBe(2))
})

describe('buildTimeline', () => {
  it('накопичувальна сума за днями', () => {
    const t = { daily: { '2026-10-01': 100, '2026-10-03': 50 }, dailySpent: {} }
    expect(buildTimeline(t, 'fixed')).toEqual([
      { d: '2026-10-01', c: 100 },
      { d: '2026-10-03', c: 150 },
    ])
  })

  it('у режимі minus_expenses віднімає витрати, у тому числі в дні без платежів', () => {
    const t = { daily: { '2026-10-01': 100 }, dailySpent: { '2026-10-02': 30 } }
    expect(buildTimeline(t, 'minus_expenses')).toEqual([
      { d: '2026-10-01', c: 100 },
      { d: '2026-10-02', c: 70 },
    ])
  })

  it('стискає до maxPoints, зберігаючи першу й останню точки', () => {
    const daily: Record<string, number> = {}
    for (let i = 0; i < 400; i++) daily[new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10)] = 1
    const points = buildTimeline({ daily, dailySpent: {} }, 'fixed', 100)
    expect(points).toHaveLength(100)
    expect(points[0]?.c).toBe(1)
    expect(points.at(-1)?.c).toBe(400)
  })
})
