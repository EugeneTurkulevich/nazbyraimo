/** Гроші - цілі копійки. Валюта: гривня. */

const formatter = new Intl.NumberFormat('uk-UA', {
  style: 'currency',
  currency: 'UAH',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
})

/** 123456 → «1 234,56 ₴»; 120000 → «1 200 ₴». */
export function formatUah(kopiykas: number): string {
  return formatter.format(kopiykas / 100)
}

/** Гривні (можна з комою) → копійки. Повертає null, якщо не число. */
export function parseUah(input: string | number): number | null {
  const text = typeof input === 'number' ? String(input) : input
  const normalized = text.replace(/\s/g, '').replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null
  return Math.round(Number(normalized) * 100)
}

export const MAX_AMOUNT = 100_000_000_00 // 100 млн ₴ у копійках

/** Відсоток 0..100 (з обмеженням), null якщо цілі немає. */
export function percentOf(part: number, whole: number | null): number | null {
  if (whole === null || whole <= 0) return null
  return Math.max(0, Math.min(100, (part / whole) * 100))
}
