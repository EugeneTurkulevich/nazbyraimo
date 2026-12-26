import { describe, expect, it } from 'vitest'
import { ID_ALPHABET, ID_ENTROPY_BITS, ID_LENGTH, ID_PATTERN, generateId, isId, parseId } from './ids'

describe('generateId', () => {
  it('дає 13 символів: тип + 12 випадкових a-z0-9', () => {
    for (const type of ['fundraiser', 'collection', 'receipt', 'society'] as const) {
      const id = generateId(type)
      expect(id).toHaveLength(ID_LENGTH)
      expect(id).toMatch(ID_PATTERN)
    }
  })

  it('префікс відповідає типу', () => {
    expect(generateId('fundraiser')[0]).toBe('0')
    expect(generateId('collection')[0]).toBe('1')
    expect(generateId('receipt')[0]).toBe('2')
    expect(generateId('society')[0]).toBe('3')
  })

  it('ентропія не менша за ~60 біт', () => {
    expect(ID_ENTROPY_BITS).toBeGreaterThanOrEqual(60)
  })

  it('не повторюється на великій вибірці', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 20_000; i++) seen.add(generateId('fundraiser'))
    expect(seen.size).toBe(20_000)
  })

  it('розподіл символів рівномірний (без зміщення за модулем)', () => {
    const counts = new Map<string, number>()
    const total = 30_000
    for (let i = 0; i < total; i++) {
      for (const ch of generateId('fundraiser').slice(1)) counts.set(ch, (counts.get(ch) ?? 0) + 1)
    }
    const expected = (total * 12) / ID_ALPHABET.length
    for (const ch of ID_ALPHABET) {
      const count = counts.get(ch) ?? 0
      // Допуск ±8% від очікуваного (~10 тис. входжень на символ).
      expect(Math.abs(count - expected) / expected).toBeLessThan(0.08)
    }
  })

  it('відкидає байти ≥ 252 і не залежить від них', () => {
    const calls: number[] = []
    // Спершу лише відкидані байти, потім 0..11 → «abcdefghijkl».
    const source = (length: number) => {
      calls.push(length)
      if (calls.length === 1) return new Uint8Array(length).fill(255)
      return Uint8Array.from({ length }, (_, i) => i % 12)
    }
    expect(generateId('fundraiser', source)).toBe('0abcdefghijkl')
    expect(calls.length).toBe(2)
  })
})

describe('parseId / isId', () => {
  it('розпізнає тип за першим символом', () => {
    expect(parseId('0abcdefghijkl')).toEqual({ type: 'fundraiser', id: '0abcdefghijkl' })
    expect(parseId('1abcdefghijkl')?.type).toBe('collection')
    expect(parseId('2abcdefghijkl')?.type).toBe('receipt')
    expect(parseId('3abcdefghijkl')?.type).toBe('society')
  })

  it('відхиляє неправильні значення', () => {
    for (const bad of ['', 'login', '4abcdefghijkl', '0ABCDEFGHIJKL', '0abcdefghijk', '0abcdefghijklm', '0abcdefghij-l']) {
      expect(parseId(bad)).toBeNull()
    }
  })

  it('isId перевіряє тип', () => {
    expect(isId('0abcdefghijkl', 'fundraiser')).toBe(true)
    expect(isId('0abcdefghijkl', 'collection')).toBe(false)
    expect(isId(42)).toBe(false)
  })
})
