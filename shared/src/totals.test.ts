import { describe, expect, it } from 'vitest'
import {
  applyExpense,
  applyPayment,
  emptyTotals,
  hasPriorPayment,
  recomputeTotals,
  removeRecentPayment,
  toPaymentSummary,
  upsertRecentPayment,
  type CountableExpense,
  type CountablePayment,
} from './totals'

const NOON = Date.UTC(2026, 9, 13, 12, 0, 0)

function payment(overrides: Partial<CountablePayment> = {}): CountablePayment {
  return { amount: 10_000, state: 'confirmed', donor: 'unknown', participant: null, paidAt: NOON, ...overrides }
}

describe('applyPayment', () => {
  it('невідомий донор іде в anon', () => {
    const t = applyPayment(emptyTotals(), payment(), 1)
    expect(t.collected).toBe(10_000)
    expect(t.anon).toBe(10_000)
    expect(t.byKey).toEqual({})
    expect(t.paymentsCount).toBe(1)
  })

  it('відомий донор іде в shown по ключу', () => {
    const t = applyPayment(emptyTotals(), payment({ donor: 'known', participant: { key: '12', name: 'квартира 12' } }), 1)
    expect(t.byKey['12']).toEqual({ name: 'квартира 12', shown: 10_000, hidden: 0 })
    expect(t.anon).toBe(0)
  })

  it('«відомо, але не показувати» - у hidden і в anon, але ключ рахується сплаченим', () => {
    const t = applyPayment(emptyTotals(), payment({ donor: 'hidden', participant: { key: '12', name: 'квартира 12' } }), 1)
    expect(t.byKey['12']).toEqual({ name: 'квартира 12', shown: 0, hidden: 10_000 })
    expect(t.anon).toBe(10_000)
    expect(t.collected).toBe(10_000)
  })

  it('відхилений платіж не змінює підсумки', () => {
    const t = emptyTotals()
    expect(applyPayment(t, payment({ state: 'rejected' }), 1)).toBe(t)
  })

  it('додавання з наступним прибиранням повертає порожні підсумки', () => {
    const p = payment({ donor: 'known', participant: { key: '5', name: 'квартира 5' } })
    const back = applyPayment(applyPayment(emptyTotals(), p, 1), p, -1)
    expect(back).toEqual(emptyTotals())
  })

  it('день рахується за київським часом', () => {
    // 21:30 UTC 13 жовтня = 00:30 14 жовтня у Києві (UTC+3).
    const t = applyPayment(emptyTotals(), payment({ paidAt: Date.UTC(2026, 9, 13, 21, 30) }), 1)
    expect(Object.keys(t.daily)).toEqual(['2026-10-14'])
  })
})

describe('hasPriorPayment', () => {
  const who = { key: '7', name: 'квартира 7' }

  it('немає внесків - це перший', () => {
    expect(hasPriorPayment(emptyTotals(), '7')).toBe(false)
  })

  it('є підтверджений внесок цього учасника, але не інших', () => {
    const t = applyPayment(emptyTotals(), payment({ donor: 'known', participant: who }), 1)
    expect(hasPriorPayment(t, '7')).toBe(true)
    expect(hasPriorPayment(t, '8')).toBe(false)
  })

  it('приховані внески теж рахуються (учасник усе одно вже вносив)', () => {
    const t = applyPayment(emptyTotals(), payment({ donor: 'hidden', participant: who }), 1)
    expect(hasPriorPayment(t, '7')).toBe(true)
  })

  it('після відхилення єдиного внеску учасник знову «перший»', () => {
    const p = payment({ donor: 'known', participant: who })
    const t = applyPayment(applyPayment(emptyTotals(), p, 1), p, -1)
    expect(hasPriorPayment(t, '7')).toBe(false)
  })
})

describe('applyExpense', () => {
  it('додає витрати й не чіпає зібране', () => {
    const e: CountableExpense = { amount: 2_000, state: 'confirmed', spentAt: NOON }
    const t = applyExpense(applyPayment(emptyTotals(), payment(), 1), e, 1)
    expect(t.spent).toBe(2_000)
    expect(t.collected).toBe(10_000)
    expect(t.expensesCount).toBe(1)
  })

  it('відхилена витрата не враховується', () => {
    const t = emptyTotals()
    expect(applyExpense(t, { amount: 1, state: 'rejected', spentAt: NOON }, 1)).toBe(t)
  })
})

describe('інкрементальні підсумки = повний перерахунок', () => {
  it('на випадковій послідовності операцій', () => {
    // Детермінований генератор, щоб тест був відтворюваним.
    let seed = 42
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296
      return seed / 4294967296
    }
    const keys = ['1', '2', '3', '4']
    const live: CountablePayment[] = []
    let incremental = emptyTotals()
    for (let i = 0; i < 400; i++) {
      if (live.length > 0 && rnd() < 0.3) {
        const removed = live.splice(Math.floor(rnd() * live.length), 1)[0]!
        incremental = applyPayment(incremental, removed, -1)
        continue
      }
      const donor = (['known', 'unknown', 'hidden'] as const)[Math.floor(rnd() * 3)]!
      const key = keys[Math.floor(rnd() * keys.length)]!
      const p = payment({
        amount: 100 + Math.floor(rnd() * 50_000),
        donor,
        participant: donor === 'unknown' ? null : { key, name: `кв ${key}` },
        paidAt: NOON + Math.floor(rnd() * 20) * 86_400_000,
      })
      live.push(p)
      incremental = applyPayment(incremental, p, 1)
    }
    expect(incremental).toEqual(recomputeTotals(live, []))
  })
})

describe('списки «останнє»', () => {
  const make = (id: string, at: number) =>
    toPaymentSummary({ id, paidAt: at, amount: 1, donor: 'unknown', participant: null, method: 'cash' })

  it('тримає не більше 20 і відсортовані за часом', () => {
    let list: ReturnType<typeof make>[] = []
    for (let i = 0; i < 30; i++) list = upsertRecentPayment(list, make(`p${i}`, i))
    expect(list).toHaveLength(20)
    expect(list[0]?.id).toBe('p29')
    expect(list.at(-1)?.id).toBe('p10')
  })

  it('оновлення того ж id не дублює; видалення прибирає', () => {
    let list = upsertRecentPayment([], make('a', 1))
    list = upsertRecentPayment(list, make('a', 2))
    expect(list).toHaveLength(1)
    expect(removeRecentPayment(list, 'a')).toEqual([])
  })
})
