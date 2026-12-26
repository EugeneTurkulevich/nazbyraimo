/**
 * Коди сутностей. Довжина всюди однакова: 1 символ типу + 12 випадкових.
 * 36^12 ≈ 4,7·10^18 ≈ 62 біти ентропії (рішення: ~60 біт).
 */

export type EntityType = 'fundraiser' | 'collection' | 'receipt' | 'society'

export const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
export const ID_RANDOM_LENGTH = 12
export const ID_LENGTH = ID_RANDOM_LENGTH + 1

export const TYPE_PREFIX: Record<EntityType, string> = {
  fundraiser: '0',
  collection: '1',
  receipt: '2',
  society: '3',
}

const PREFIX_TYPE: Record<string, EntityType> = {
  '0': 'fundraiser',
  '1': 'collection',
  '2': 'receipt',
  '3': 'society',
}

export const ID_PATTERN = /^[0123][a-z0-9]{12}$/

/** Скільки біт випадковості в коді. */
export const ID_ENTROPY_BITS = ID_RANDOM_LENGTH * Math.log2(ID_ALPHABET.length)

export type RandomBytes = (length: number) => Uint8Array

declare const crypto: { getRandomValues<T extends ArrayBufferView>(array: T): T }

const secureRandomBytes: RandomBytes = (length) => {
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return bytes
}

/**
 * Генерує код із криптографічного генератора.
 * Байти ≥ 252 відкидаються, щоб не було зміщення (256 не ділиться на 36 націло).
 */
export function generateId(type: EntityType, randomBytes: RandomBytes = secureRandomBytes): string {
  const alphabetSize = ID_ALPHABET.length
  const limit = 256 - (256 % alphabetSize)
  let out = TYPE_PREFIX[type]
  while (out.length < ID_LENGTH) {
    for (const byte of randomBytes(ID_LENGTH * 2)) {
      if (byte >= limit) continue
      out += ID_ALPHABET[byte % alphabetSize]
      if (out.length === ID_LENGTH) break
    }
  }
  return out
}

export function parseId(value: string): { type: EntityType; id: string } | null {
  if (!ID_PATTERN.test(value)) return null
  const type = PREFIX_TYPE[value.charAt(0)]
  return type ? { type, id: value } : null
}

export function isId(value: unknown, type?: EntityType): value is string {
  if (typeof value !== 'string') return false
  const parsed = parseId(value)
  return parsed !== null && (type === undefined || parsed.type === type)
}
