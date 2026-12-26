import { describe, expect, it } from 'vitest'
import { emptyTotals } from './totals'
import { DEFAULT_VISIBILITY, buildCard, buildView } from './visibility'
import type { FundraiserDoc } from './types'
import {
  applyShared,
  balanceOf,
  buildSharedView,
  emptyShared,
  expenseDeltas,
  isSharedFund,
  isSharedMode,
  sharedNeed,
  sharedRows,
  sharedSpent,
  transferDeltas,
  withSharedState,
} from './shared-fund'
import { splitEqual } from './balance'

const NAMES: Record<string, string> = { a: 'A', b: 'B', c: 'C' }
const nameOf = (key: string) => NAMES[key] ?? '?'

/** Витрата `total`, яку заплатив `payer`, порівну між `keys`. */
function expense(state = emptyShared(), payer: string, total: number, keys: string[], sign: 1 | -1 = 1) {
  const shares = splitEqual(total, keys, payer) as Record<string, number>
  return applyShared(state, expenseDeltas({ key: payer, name: nameOf(payer) }, total, shares, nameOf, sign), { expenses: sign })
}

const transfer = (state: ReturnType<typeof emptyShared>, from: string, to: string, amount: number, sign: 1 | -1 = 1) =>
  applyShared(state, transferDeltas({ key: from, name: nameOf(from) }, { key: to, name: nameOf(to) }, amount, sign), { transfers: sign })

const balances = (state: ReturnType<typeof emptyShared>) => Object.fromEntries(Object.entries(state.positions).map(([key, entry]) => [key, balanceOf(entry)]))

describe('приклад із автом: A заправив на 900, B на 1800, ділимо порівну на A, B, C (суми діляться націло)', () => {
  const afterExpenses = expense(expense(emptyShared(), 'a', 90_000, ['a', 'b', 'c']), 'b', 180_000, ['a', 'b', 'c'])

  it('позиції: A у нулі, B винні 900, C винен 900; потреба 900', () => {
    expect(balances(afterExpenses)).toEqual({ a: 0, b: 90_000, c: -90_000 })
    expect(sharedNeed(afterExpenses)).toBe(90_000)
    expect(sharedSpent(afterExpenses)).toBe(270_000)
    expect(afterExpenses.expenses).toBe(2)
  })

  it('внесок C → B на 900 закриває все', () => {
    const settled = transfer(afterExpenses, 'c', 'b', 90_000)
    expect(balances(settled)).toEqual({ a: 0, b: 0, c: 0 })
    expect(sharedNeed(settled)).toBe(0)
    expect(settled.transfers).toBe(1)
  })

  it('внесок наперед: C дає A 500 - A тепер винен C 500, а C ще винен менше', () => {
    const advanced = transfer(afterExpenses, 'c', 'a', 50_000)
    expect(balances(advanced)).toEqual({ a: -50_000, b: 90_000, c: -40_000 })
    expect(sharedNeed(advanced)).toBe(90_000)
  })

  it('скасування передачі повертає попередній стан', () => {
    const settled = transfer(afterExpenses, 'c', 'b', 90_000)
    expect(transfer(settled, 'c', 'b', 90_000, -1).positions).toEqual(afterExpenses.positions)
  })
})

describe('інваріанти', () => {
  it('сума всіх позицій завжди нуль, а потреба не від\'ємна', () => {
    let state = emptyShared()
    state = expense(state, 'a', 1001, ['a', 'b', 'c'])
    state = expense(state, 'c', 777, ['a', 'c'])
    state = transfer(state, 'b', 'a', 123)
    state = expense(state, 'b', 5, ['a', 'b', 'c'])
    expect(Object.values(balances(state)).reduce((a, b) => a + b, 0)).toBe(0)
    expect(sharedNeed(state)).toBeGreaterThanOrEqual(0)
  })

  it('скасування витрати знімає її слід повністю', () => {
    const base = expense(emptyShared(), 'a', 900, ['a', 'b', 'c'])
    const both = expense(base, 'b', 300, ['a', 'b'])
    const back = expense(both, 'b', 300, ['a', 'b'], -1)
    expect(back.positions).toEqual(base.positions)
    expect(back.expenses).toBe(1)
  })

  it('залишок копійок: платник бере його на себе, позиції сходяться', () => {
    const state = expense(emptyShared(), 'a', 1000, ['a', 'b', 'c'])
    expect(balances(state)).toEqual({ a: 1000 - 334, b: -333, c: -333 })
  })

  it('кількості не йдуть нижче нуля', () => {
    expect(applyShared(emptyShared(), [], { expenses: -3, transfers: -1 })).toMatchObject({ expenses: 0, transfers: 0 })
  })

  it('не змінює вхідний стан', () => {
    const state = emptyShared()
    expense(state, 'a', 100, ['a', 'b'])
    expect(state).toEqual(emptyShared())
  })

  it('платник пам\'ятає останній нік', () => {
    const state = applyShared(expense(emptyShared(), 'a', 100, ['a', 'b']), [{ key: 'a', name: 'Нове імʼя' }])
    expect(state.positions.a?.name).toBe('Нове імʼя')
  })
})

const fund = (patch: Partial<FundraiserDoc> = {}): FundraiserDoc => ({
  id: '0aaaaaaaaaaaa',
  ownerUid: 'u',
  title: 'На бензин',
  description: '',
  coverUrl: null,
  status: 'active',
  startsAt: 0,
  deadlineAt: null,
  completedAt: null,
  target: { amount: null, mode: 'cover_expenses', onReach: 'continue' },
  audience: { label: 'учасник', kind: 'list', items: [{ key: 'a', name: 'A' }, { key: 'b', name: 'B' }, { key: 'c', name: 'C' }] },
  methods: { cash: true, noncash: true, jars: [] },
  visibility: { ...DEFAULT_VISIBILITY },
  telegram: { enabled: false, chatId: '', template: '', onBank: true, onManual: true, hasToken: false },
  totals: emptyTotals(),
  pending: 0,
  recentPayments: [],
  recentExpenses: [],
  inCollections: [],
  societyId: '3aaaaaaaaaaaa',
  shared: emptyShared(),
  viewHashes: { public: '', participants: '' },
  createdAt: 0,
  updatedAt: 0,
  ...patch,
})

describe('збір зі станом', () => {
  const state = expense(expense(emptyShared(), 'a', 90_000, ['a', 'b', 'c']), 'b', 180_000, ['a', 'b', 'c'])

  it('режим і ознака спільного збору', () => {
    expect(isSharedMode({ mode: 'cover_expenses' })).toBe(true)
    expect(isSharedMode({ mode: 'cover_reserve' })).toBe(false)
    expect(isSharedMode({ mode: 'fixed' })).toBe(false)
    expect(isSharedFund(fund())).toBe(true)
    expect(isSharedFund(fund({ shared: null }))).toBe(false)
    expect(isSharedFund({})).toBe(false)
  })

  it('підсумки виводяться зі стану: «потрібно докинути» збігається з потребою', () => {
    const next = withSharedState(fund(), state)
    expect(next.totals.spent).toBe(270_000)
    expect(next.totals.collected).toBe(180_000)
    expect(next.totals.collected - next.totals.spent).toBe(-90_000)
    expect(next.totals.expensesCount).toBe(2)
    expect(next.totals.paymentsCount).toBe(0)
    expect(next.shared).toBe(state)
  })

  it('після повного розрахунку потреба нуль', () => {
    const settled = withSharedState(fund(), transfer(state, 'c', 'b', 90_000))
    expect(settled.totals.collected - settled.totals.spent).toBe(0)
    expect(settled.totals.paymentsCount).toBe(1)
  })

  it('рядки: усі зі складу збору, найбільший плюс першим, вийшовший з боргом лишається', () => {
    const f = fund({ shared: applyShared(state, expenseDeltas({ key: 'x', name: 'Колишній' }, 100, { x: 50, a: 50 }, (k) => (k === 'x' ? 'Колишній' : 'A')), { expenses: 1 }) })
    const rows = sharedRows(f)
    expect(rows.map((row) => row.key)).toEqual(['b', 'x', 'a', 'c'])
    expect(rows.find((row) => row.key === 'x')).toMatchObject({ name: 'Колишній', spent: 100, share: 50, balance: 50 })
    expect(sharedRows(fund()).map((row) => row.key).sort()).toEqual(['a', 'b', 'c'])
    expect(sharedRows(fund({ shared: emptyShared() })).every((row) => row.balance === 0 && row.spent === 0)).toBe(true)
  })

  it('вийшовший без руху в рядках не показується', () => {
    const f = fund({ shared: { positions: { gone: { name: 'Хтось', spent: 0, share: 0, sent: 0, received: 0 } }, expenses: 0, transfers: 0 } })
    expect(sharedRows(f).map((row) => row.key)).not.toContain('gone')
  })

  it('подання для учасників: товариство, рядки, потреба, лічильники; для звичайного збору - null', () => {
    const view = buildSharedView(fund({ shared: state }))
    expect(view).toMatchObject({ sid: '3aaaaaaaaaaaa', need: 90_000, expenses: 2, transfers: 0 })
    expect(view?.rows).toHaveLength(3)
    expect(buildSharedView(fund({ shared: null }))).toBeNull()
  })
})

describe('проєкції спільного збору', () => {
  const f = withSharedState(fund(), expense(emptyShared(), 'a', 100_000, ['a', 'b']))

  it('публічна проєкція порожня й позначена «лише для учасників»', () => {
    const view = buildView(f, 'public', 1)
    expect(view).toMatchObject({ title: '', description: '', collected: null, spent: null, expenses: null, membersOnly: true })
    expect(view.shared).toBeUndefined()
  })

  it('учасникам видно позиції, суму витрат і зведення', () => {
    const view = buildView(f, 'participants', 1)
    expect(view.title).toBe('На бензин')
    expect(view.spent).toBe(100_000)
    expect(view.shared).toMatchObject({ need: 50_000, expenses: 1 })
    expect(view.membersOnly).toBeUndefined()
  })

  it('звичайний збір не отримує нових полів у проєкціях', () => {
    const plain = fund({ shared: null, societyId: null })
    expect('shared' in buildView(plain, 'participants', 1)).toBe(false)
    expect('membersOnly' in buildView(plain, 'public', 1)).toBe(false)
  })

  it('у колекціях спільний збір картки не має', () => {
    expect(buildCard(f)).toMatchObject({ title: '', collected: null, target: null })
  })
})
