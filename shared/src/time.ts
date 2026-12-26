export const TIME_ZONE = 'Europe/Kyiv'

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** epoch ms → «YYYY-MM-DD» за київським часом. */
export function dayKey(ms: number): string {
  return dayFormatter.format(new Date(ms))
}

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR
