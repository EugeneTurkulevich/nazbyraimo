import { planReserve } from './plans'
import { DAY } from './time'
import type { FundraiserDoc, FundraiserStatus, TargetMode, Totals } from './types'

/**
 * Сума, що йде в прогрес до цілі.
 * - `fixed`: усе зібране (гросс). Витрати на прогрес не впливають.
 * - `minus_expenses`, `cover_expenses`: зібране мінус витрати («на рахунку»; для cover_expenses може бути від'ємним).
 */
export function progressAmount(f: Pick<FundraiserDoc, 'target' | 'totals'>): number {
  return progressFor(f.target.mode, f.totals)
}

/** Режими, де в прогрес іде «на рахунку» (зібране мінус витрати). */
export function isNetMode(mode: TargetMode): boolean {
  return mode === 'minus_expenses' || isCoverMode(mode)
}

/** Режими покриття витрат: без цільової суми, потреба рахується від витрат. */
export function isCoverMode(mode: TargetMode): boolean {
  return mode === 'cover_expenses' || mode === 'cover_reserve'
}

export function progressFor(mode: TargetMode, totals: Pick<Totals, 'collected' | 'spent'>): number {
  return isNetMode(mode) ? totals.collected - totals.spent : totals.collected
}

/**
 * Скільки треба докинути (режими покриття): витрати плюс запас мінус зібране, не менше нуля.
 * Для cover_expenses запасу немає (0): це «докинути до нуля».
 */
export function coverNeed(totals: Pick<Totals, 'collected' | 'spent'>, reserve = 0): number {
  return Math.max(0, totals.spent + reserve - totals.collected)
}

/** Стан балансу в режимах покриття: нижче нуля, нижче запасу, не нижче запасу. */
export type CoverZone = 'negative' | 'below_reserve' | 'ok'

export function coverZone(balance: number, reserve: number): CoverZone {
  if (balance < 0) return 'negative'
  return balance < reserve ? 'below_reserve' : 'ok'
}

/** Запас для зборів у режимі `cover_reserve` (для інших - 0). */
export function reserveOf(f: Pick<FundraiserDoc, 'target' | 'plans'>, now: number): number {
  return f.target.mode === 'cover_reserve' ? planReserve(f.plans ?? [], now) : 0
}

/**
 * Орієнтир «по стільки з кожної позиції»: потреба, поділена на кількість позицій словника,
 * з округленням угору. Лише підказка (власник: у колективі всі самі знають, хто скільки скидається).
 * Без потреби чи без словника - null.
 */
export function shareHint(need: number, audienceSize: number): number | null {
  if (need <= 0 || audienceSize <= 0) return null
  return Math.ceil(need / audienceSize)
}

export function isTargetReached(f: Pick<FundraiserDoc, 'target' | 'totals'>): boolean {
  const { amount } = f.target
  return amount !== null && progressAmount(f) >= amount
}

/** Чи треба автоматично закрити збір (ціль досягнута, увімкнено автозакриття). */
export function shouldAutoClose(
  f: Pick<FundraiserDoc, 'target' | 'totals' | 'status'>,
): boolean {
  return f.status === 'active' && f.target.onReach === 'autoclose' && isTargetReached(f)
}

export type CounterKind = 'upcoming' | 'left' | 'overdue' | 'open' | 'completed'

export interface Counter {
  kind: CounterKind
  /** Мілісекунди: до початку / до дедлайну / після дедлайну / з початку / тривалість. */
  ms: number
}

/**
 * Лічильник часу збору.
 * До старту - скільки до початку; до дедлайну - скільки лишилось; після дедлайну без
 * завершення - «прострочено на»; завершений - зупинено; без дедлайну - скільки триває.
 */
export function counterState(
  f: { status: FundraiserStatus; startsAt: number; deadlineAt: number | null; completedAt: number | null },
  now: number,
): Counter {
  if (f.status === 'completed') {
    return { kind: 'completed', ms: Math.max(0, (f.completedAt ?? now) - f.startsAt) }
  }
  if (now < f.startsAt) return { kind: 'upcoming', ms: f.startsAt - now }
  if (f.deadlineAt === null) return { kind: 'open', ms: now - f.startsAt }
  if (now <= f.deadlineAt) return { kind: 'left', ms: f.deadlineAt - now }
  return { kind: 'overdue', ms: now - f.deadlineAt }
}

/** Цілі дні (округлення вгору) для підписів на кшталт «залишилось 3 дні». */
export function wholeDays(ms: number): number {
  return Math.ceil(ms / DAY)
}

/** Динаміка збору: накопичувальна сума за днями (не більше `maxPoints` точок). */
export function buildTimeline(
  totals: Pick<Totals, 'daily' | 'dailySpent'>,
  mode: TargetMode,
  maxPoints = 120,
): { d: string; c: number }[] {
  const days = new Set(Object.keys(totals.daily))
  if (isNetMode(mode)) for (const d of Object.keys(totals.dailySpent)) days.add(d)
  const sorted = [...days].sort()
  let running = 0
  const points = sorted.map((d) => {
    running += totals.daily[d] ?? 0
    if (isNetMode(mode)) running -= totals.dailySpent[d] ?? 0
    return { d, c: running }
  })
  if (points.length <= maxPoints) return points
  // Стискаємо рівномірно, зберігаючи першу й останню точки.
  const out: { d: string; c: number }[] = []
  const step = (points.length - 1) / (maxPoints - 1)
  for (let i = 0; i < maxPoints; i++) {
    const point = points[Math.round(i * step)]
    if (point) out.push(point)
  }
  return out
}
