import { parseId } from '@zbyraika/shared'

/**
 * Дістає код із того, що вставив користувач: повного посилання, шляху чи самого коду.
 * Повертає null, якщо коду немає.
 */
export function extractCode(input: string): string | null {
  const text = input.trim()
  if (!text) return null
  let candidate = text
  try {
    const url = new URL(text)
    candidate = url.pathname.split('/').filter(Boolean)[0] ?? ''
  } catch {
    candidate = text.replace(/^\/+/, '').split(/[/?#\s]/)[0] ?? ''
  }
  const code = candidate.toLowerCase()
  return parseId(code) ? code : null
}
