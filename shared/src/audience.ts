import type { Audience, AudienceItem, Participant, PersonEntry } from './types'

/** Максимум позицій у словнику цільової аудиторії. */
export const MAX_AUDIENCE_ITEMS = 2000

/** Усі позиції словника. Для діапазону генеруються «квартира 1», «квартира 2», ... */
export function audienceItems(audience: Audience): AudienceItem[] {
  if (audience.kind === 'list') return audience.items
  const items: AudienceItem[] = []
  for (let n = audience.min; n <= audience.max; n++) {
    items.push({ key: String(n), name: `${audience.label} ${n}` })
  }
  return items
}

/** Кількість позицій словника (для діапазону без генерації самих позицій). */
export function audienceSize(audience: Audience): number {
  return audience.kind === 'list' ? audience.items.length : Math.max(0, audience.max - audience.min + 1)
}

export function findAudienceItem(audience: Audience, key: string): AudienceItem | null {
  if (audience.kind === 'range') {
    if (!/^\d{1,6}$/.test(key)) return null
    const n = Number(key)
    if (n < audience.min || n > audience.max) return null
    return { key: String(n), name: `${audience.label} ${n}` }
  }
  return audience.items.find((item) => item.key === key) ?? null
}

/** Ключ для довільного імені (збір без словника). Безпечний як ключ мапи Firestore. */
export function freeFormKey(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[./\\[\]*~`]/g, '_')
    .slice(0, 60)
  return `f:${slug}`
}

/**
 * Визначає учасника платежу.
 * - Зі словником: потрібен валідний `key`, інакше null.
 * - Без словника: довільне `name` стає ключем `f:…`.
 */
export function resolveParticipant(
  audience: Audience | null,
  input: { key?: string | null; name?: string | null },
): Participant | null {
  if (audience) {
    if (!input.key) return null
    const item = findAudienceItem(audience, input.key)
    return item ? { key: item.key, name: item.name } : null
  }
  const name = input.name?.trim().replace(/\s+/g, ' ')
  if (!name) return null
  return { key: freeFormKey(name), name: name.slice(0, 80) }
}

/** Скільки збережених списків людей може мати один адмін. */
/**
 * Та сама людина в словнику іншого збору: для спільних списків це однаковий ключ, для списків, введених
 * вручну, - те саме імʼя (без урахування регістру). Діапазони зіставляються за номером (та сама квартира),
 * список і діапазон між собою не зіставляються. Нічого не знайшли - null: обирати доведеться вручну.
 */
export function matchAudienceKey(source: { audience: Audience; key: string }, target: Audience): string | null {
  const item = findAudienceItem(source.audience, source.key)
  if (!item) return null
  if (source.audience.kind !== target.kind) return null
  const sameKey = findAudienceItem(target, source.key)
  if (sameKey) return sameKey.key
  if (target.kind !== 'list') return null
  const wanted = item.name.trim().toLowerCase()
  return target.items.find((candidate) => candidate.name.trim().toLowerCase() === wanted)?.key ?? null
}

export const MAX_PEOPLE_LISTS = 20

/**
 * Застосовує збережений список людей до словника збору: позиції отримують ті самі ключі, що й
 * у списку (тому «та сама людина» в різних зборах - це однаковий ключ). Зливає, а не замінює:
 * нових людей додає, імена наявних за ключем оновлює, нічого не видаляє. Позиції, введені вручну,
 * лишаються (ключів зі списків вони не мають). Діапазон замінюється списком.
 */
export function mergePeopleIntoAudience(
  existing: Audience | null,
  people: readonly PersonEntry[],
  label = 'учасник',
): { label: string; kind: 'list'; items: { key: string; name: string }[] } {
  const items = existing?.kind === 'list' ? existing.items.map((item) => ({ key: item.key, name: item.name })) : []
  const index = new Map(items.map((item, i) => [item.key, i]))
  for (const person of people) {
    const at = index.get(person.key)
    if (at === undefined) {
      index.set(person.key, items.length)
      items.push({ key: person.key, name: person.name })
    } else {
      items[at] = { key: person.key, name: person.name }
    }
  }
  return { label: existing?.label ?? label, kind: 'list', items }
}

/** Вхід словника від клієнта: у списку ключі елементів необовʼязкові. */
export type AudienceInput =
  | { label: string; kind: 'range'; min: number; max: number }
  | { label: string; kind: 'list'; items: { key?: string; name: string }[] }

/**
 * Нормалізує словник: зберігає наявні ключі елементів списку, новим видає унікальні
 * ключі `i<n>`. Ключі стабільні між редагуваннями.
 */
export function normalizeAudience(audience: AudienceInput | null): Audience | null {
  if (!audience) return null
  if (audience.kind === 'range') return audience
  const used = new Set<string>()
  let counter = 0
  for (const item of audience.items) {
    const m = /^i(\d+)$/.exec(item.key ?? '')
    if (m) counter = Math.max(counter, Number(m[1]))
  }
  const items: AudienceItem[] = []
  for (const item of audience.items) {
    let key = item.key
    if (!key || used.has(key)) key = `i${++counter}`
    used.add(key)
    items.push({ key, name: item.name.trim() })
  }
  return { label: audience.label, kind: 'list', items }
}
