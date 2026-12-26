import { describe, expect, it } from 'vitest'
import { addPeriod, fromKyiv, kyivParts } from './periods'

const at = (y: number, m: number, d: number, h = 0, mi = 0, s = 0) => fromKyiv({ y, m, d, h, mi, s })

describe('kyivParts / fromKyiv', () => {
  it('взимку Київ на 2 години попереду UTC, влітку - на 3', () => {
    expect(kyivParts(Date.UTC(2026, 0, 15, 10, 0, 0))).toEqual({ y: 2026, m: 1, d: 15, h: 12, mi: 0, s: 0 })
    expect(kyivParts(Date.UTC(2026, 6, 15, 10, 0, 0))).toEqual({ y: 2026, m: 7, d: 15, h: 13, mi: 0, s: 0 })
  })

  it('перетворення туди й назад збігається', () => {
    expect(at(2026, 1, 15, 12)).toBe(Date.UTC(2026, 0, 15, 10))
    expect(at(2026, 7, 15, 13)).toBe(Date.UTC(2026, 6, 15, 10))
    const ms = Date.UTC(2026, 9, 14, 21, 30, 15)
    expect(fromKyiv(kyivParts(ms))).toBe(ms)
  })

  it('північ за київським часом - це не північ UTC', () => {
    expect(kyivParts(at(2026, 3, 1))).toMatchObject({ d: 1, h: 0, mi: 0 })
  })
})

describe('addPeriod: місяць', () => {
  it('те саме число й локальний час через місяць', () => {
    expect(kyivParts(addPeriod(at(2026, 1, 15, 9, 30), { kind: 'month' }, 1))).toMatchObject({ y: 2026, m: 2, d: 15, h: 9, mi: 30 })
  })

  it('31-ше число у короткому місяці - його останній день, а далі знову 31-ше (рахунок від початку)', () => {
    const start = at(2026, 1, 31)
    expect(kyivParts(addPeriod(start, { kind: 'month' }, 1))).toMatchObject({ m: 2, d: 28 })
    expect(kyivParts(addPeriod(start, { kind: 'month' }, 2))).toMatchObject({ m: 3, d: 31 })
    expect(kyivParts(addPeriod(start, { kind: 'month' }, 3))).toMatchObject({ m: 4, d: 30 })
  })

  it('високосний рік', () => {
    expect(kyivParts(addPeriod(at(2028, 1, 31), { kind: 'month' }, 1))).toMatchObject({ y: 2028, m: 2, d: 29 })
  })

  it('перехід через рік і від’ємний зсув', () => {
    expect(kyivParts(addPeriod(at(2026, 12, 15), { kind: 'month' }, 2))).toMatchObject({ y: 2027, m: 2, d: 15 })
    expect(kyivParts(addPeriod(at(2026, 3, 31), { kind: 'month' }, -1))).toMatchObject({ y: 2026, m: 2, d: 28 })
  })

  it('локальний час тримається й через перехід на літній час', () => {
    // 15 березня - ще зимовий час, 15 квітня - вже літній.
    expect(kyivParts(addPeriod(at(2026, 3, 15, 9), { kind: 'month' }, 1))).toMatchObject({ m: 4, d: 15, h: 9 })
  })

  it('частки секунди зберігаються (кінець доби 23:59:59.999)', () => {
    const end = at(2026, 1, 31, 23, 59, 59) + 999
    const shifted = addPeriod(end, { kind: 'month' }, 1)
    expect(kyivParts(shifted)).toMatchObject({ m: 2, d: 28, h: 23, mi: 59, s: 59 })
    expect(shifted % 1000).toBe(999)
  })
})

describe('addPeriod: кількість днів', () => {
  it('календарні дні, а не 24-годинні проміжки: літній час не зсуває годину', () => {
    // У ніч на 29 березня 2026 Київ переходить на літній час: доба 29-го триває 23 години.
    const start = at(2026, 3, 28)
    const shifted = addPeriod(start, { kind: 'days', days: 2 }, 1)
    expect(kyivParts(shifted)).toMatchObject({ m: 3, d: 30, h: 0 })
    expect(shifted - start).toBe(47 * 3_600_000)
  })

  it('кратні зсуви: 14 днів × 3', () => {
    expect(kyivParts(addPeriod(at(2026, 1, 1), { kind: 'days', days: 14 }, 3))).toMatchObject({ m: 2, d: 12 })
  })

  it('нуль повторень не змінює момент', () => {
    const ms = at(2026, 5, 5, 5)
    expect(addPeriod(ms, { kind: 'days', days: 7 }, 0)).toBe(ms)
    expect(addPeriod(ms, { kind: 'month' }, 0)).toBe(ms)
  })
})
