/** Куди повертатись після входу: лише внутрішні шляхи (захист від відкритого перенаправлення). */
export function safeNext(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/'
  return value
}
