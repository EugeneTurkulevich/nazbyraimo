import type { PlanPeriod } from './types'
import { TIME_ZONE } from './time'

const partsFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

export interface LocalParts {
  y: number
  /** 1-12. */
  m: number
  d: number
  h: number
  mi: number
  s: number
}

/** epoch ms → календарні частини за київським часом. */
export function kyivParts(ms: number): LocalParts {
  const parts: Record<string, number> = {}
  for (const part of partsFormatter.formatToParts(new Date(ms))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value)
  }
  return { y: parts.year ?? 0, m: parts.month ?? 1, d: parts.day ?? 1, h: parts.hour ?? 0, mi: parts.minute ?? 0, s: parts.second ?? 0 }
}

/** Різниця між київським «настінним» часом і UTC у цей момент, мс. */
function offsetAt(ms: number): number {
  const p = kyivParts(ms)
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000
}

/** Київський «настінний» час → epoch ms (другий прохід стабілізує межі літнього часу). */
export function fromKyiv(p: LocalParts): number {
  const wall = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s)
  const first = wall - offsetAt(wall)
  return wall - offsetAt(first)
}

const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate()

/**
 * Зсув моменту на `n` періодів уперед за київським часом.
 * - `month`: те саме число й локальний час через n місяців; якщо в тому місяці немає такого числа,
 *   береться його останній день (31 січня + 1 місяць = 28/29 лютого).
 * - `days`: n·days календарних днів, локальний час не зсувається (літній час не додає й не забирає годину).
 * Рахується від переданого моменту, а не послідовно, тож 31-ше число не «з'їжджає» назавжди.
 */
export function addPeriod(ms: number, period: PlanPeriod, n: number): number {
  if (n === 0) return ms
  const p = kyivParts(ms)
  const subSecond = ((ms % 1000) + 1000) % 1000
  let { y, m, d } = p
  if (period.kind === 'month') {
    const total = y * 12 + (m - 1) + n
    y = Math.floor(total / 12)
    m = ((total % 12) + 12) % 12 + 1
    d = Math.min(d, daysInMonth(y, m))
  } else {
    const shifted = new Date(Date.UTC(y, m - 1, d + n * period.days))
    y = shifted.getUTCFullYear()
    m = shifted.getUTCMonth() + 1
    d = shifted.getUTCDate()
  }
  return fromKyiv({ y, m, d, h: p.h, mi: p.mi, s: p.s }) + subSecond
}
