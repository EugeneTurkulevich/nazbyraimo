import { DAY, HOUR, MINUTE, fromKyiv, kyivParts, periodStart, wholeDays, type Counter, type Schedule } from '@zbyraika/shared'

/** Українська множина: plural(2, ['день', 'дні', 'днів']) → «дні». */
export function plural(n: number, forms: [string, string, string]): string {
  const abs = Math.abs(n) % 100
  const last = abs % 10
  if (abs > 10 && abs < 20) return forms[2]
  if (last > 1 && last < 5) return forms[1]
  if (last === 1) return forms[0]
  return forms[2]
}

const dateFmt = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Kyiv' })
const dateShortFmt = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'short', timeZone: 'Europe/Kyiv' })
const timeFmt = new Intl.DateTimeFormat('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' })

export const formatDate = (ms: number) => dateFmt.format(new Date(ms))
export const formatDateShort = (ms: number) => dateShortFmt.format(new Date(ms))
export const formatDateTime = (ms: number) => `${dateShortFmt.format(new Date(ms))}, ${timeFmt.format(new Date(ms))}`

/** Скільки лишилось до моменту: «3 д 4 год», «2 год 15 хв», «12 хв», «менше хвилини». */
export function formatLeft(ms: number): string {
  if (ms < MINUTE) return 'менше хвилини'
  const days = Math.floor(ms / DAY)
  const hours = Math.floor((ms % DAY) / HOUR)
  const minutes = Math.floor((ms % HOUR) / MINUTE)
  if (days > 0) return hours > 0 ? `${days} д ${hours} год` : `${days} д`
  if (hours > 0) return minutes > 0 ? `${hours} год ${minutes} хв` : `${hours} год`
  return `${minutes} хв`
}

/** «YYYY-MM-DD» → «13 жовт.». */
export function formatDayKey(key: string): string {
  const [y, m, d] = key.split('-').map(Number)
  if (!y || !m || !d) return key
  return dateShortFmt.format(new Date(Date.UTC(y, m - 1, d, 12)))
}

function span(ms: number): string {
  if (ms >= DAY) {
    const days = wholeDays(ms)
    return `${days} ${plural(days, ['день', 'дні', 'днів'])}`
  }
  if (ms >= HOUR) {
    const hours = Math.floor(ms / HOUR)
    return `${hours} ${plural(hours, ['година', 'години', 'годин'])}`
  }
  const minutes = Math.max(1, Math.floor(ms / MINUTE))
  return `${minutes} ${plural(minutes, ['хвилина', 'хвилини', 'хвилин'])}`
}

export interface CounterText {
  text: string
  tone: 'info' | 'success' | 'warning' | 'neutral'
}

/** Текст лічильника часу: «Залишилось 3 дні», «Прострочено на 2 дні», «Завершено». */
export function counterText(counter: Counter): CounterText {
  switch (counter.kind) {
    case 'upcoming':
      return { text: `Старт через ${span(counter.ms)}`, tone: 'neutral' }
    case 'left':
      return { text: `Залишилось ${span(counter.ms)}`, tone: counter.ms < 2 * DAY ? 'warning' : 'info' }
    case 'overdue':
      return { text: `Прострочено на ${span(counter.ms)}`, tone: 'warning' }
    case 'open':
      return { text: `Триває ${span(counter.ms)}`, tone: 'neutral' }
    case 'completed':
      return { text: `Завершено · тривав ${span(counter.ms)}`, tone: 'success' }
  }
}

/** Текст аватара: для «квартира 18» - номер, для імен - ініціали. */
export function avatarText(name: string): string {
  const number = /(\d{1,3})\s*$/.exec(name)
  return number?.[1] ?? initials(name)
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  const letters = parts.length === 1 ? parts[0]!.slice(0, 2) : `${parts[0]![0]}${parts[1]![0]}`
  return letters.toUpperCase()
}

/** Стабільний градієнт для обкладинки без фото (за назвою). */
export function gradientFor(seed: string): string {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360
  return `linear-gradient(135deg, hsl(${h} 78% 52%) 0%, hsl(${(h + 48) % 360} 78% 46%) 100%)`
}

/** epoch ms → «YYYY-MM-DD» за київським часом, для <input type="date">. */
export function toKyivInputDate(ms: number): string {
  const p = kyivParts(ms)
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`
}

/** «YYYY-MM-DD» → початок (00:00:00) або кінець (23:59:59.999) цієї доби за київським часом. */
export function fromKyivInputDate(value: string, endOfDay: boolean): number {
  const [y = 0, m = 1, d = 1] = value.split('-').map(Number)
  return endOfDay ? fromKyiv({ y, m, d, h: 23, mi: 59, s: 59 }) + 999 : fromKyiv({ y, m, d, h: 0, mi: 0, s: 0 })
}

const monthShortFmt = new Intl.DateTimeFormat('uk-UA', { month: 'short', timeZone: 'Europe/Kyiv' })
const monthYearFmt = new Intl.DateTimeFormat('uk-UA', { month: 'short', year: '2-digit', timeZone: 'Europe/Kyiv' })

/**
 * Підпис періоду для заголовка таблиці. Календарні місяці - назва місяця (з роком, якщо не поточний),
 * решта - дата початку періоду.
 */
export function periodLabel(schedule: Pick<Schedule, 'period' | 'anchor'>, k: number, now: number): string {
  const start = periodStart(schedule, k)
  if (schedule.period.kind !== 'month' || kyivParts(schedule.anchor).d !== 1) return formatDateShort(start)
  return (kyivParts(start).y === kyivParts(now).y ? monthShortFmt : monthYearFmt).format(new Date(start))
}
