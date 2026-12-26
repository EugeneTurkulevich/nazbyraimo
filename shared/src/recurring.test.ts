import { describe, expect, it } from 'vitest'
import { forecast } from './forecast'
import { fromKyiv } from './periods'
import { amountAt, buildLedger, dueFor, lastPeriodIndex, periodIndexAt, periodStart, visiblePeriods, type Schedule } from './recurring'
import type { Plan } from './types'

const at = (y: number, m: number, d: number, h = 0) => fromKyiv({ y, m, d, h, mi: 0, s: 0 })
const UAH = 100_00 // 100 грн у копійках - зручна одиниця нижче: внесок 1000 ₴ = 10 × UAH

function schedule(overrides: Partial<Schedule> = {}): Schedule {
  return {
    period: { kind: 'month' },
    anchor: at(2026, 1, 1),
    until: null,
    amounts: [{ from: 0, amount: 100_000 }],
    members: {},
    ...overrides,
  }
}

const NOW = at(2026, 3, 10) // березень - період №2

describe('періоди', () => {
  it('місяць з 1-го числа: календарні місяці', () => {
    const s = schedule()
    expect(periodIndexAt(s, at(2026, 1, 1))).toBe(0)
    expect(periodIndexAt(s, at(2026, 2, 28, 23))).toBe(1)
    expect(periodIndexAt(s, at(2026, 3, 1))).toBe(2)
    expect(periodStart(s, 3)).toBe(at(2026, 4, 1))
  })

  it('місяць від довільного числа: період кінчається перед тим самим числом наступного місяця', () => {
    const s = schedule({ anchor: at(2026, 1, 15) })
    expect(periodIndexAt(s, at(2026, 2, 14, 23))).toBe(0)
    expect(periodIndexAt(s, at(2026, 2, 15))).toBe(1)
  })

  it('до початку першого періоду - мінус один', () => {
    expect(periodIndexAt(schedule(), at(2025, 12, 31))).toBe(-1)
  })

  it('кількість днів, у тому числі через перехід на літній час', () => {
    const s = schedule({ period: { kind: 'days', days: 14 } })
    expect(periodIndexAt(s, at(2026, 1, 14, 23))).toBe(0)
    expect(periodIndexAt(s, at(2026, 1, 15))).toBe(1)
    // Тижневі періоди від 1 березня: початок п'ятого (№4) - опівночі 29 березня, коли Київ переходить на літній час.
    const weekly = schedule({ period: { kind: 'days', days: 7 }, anchor: at(2026, 3, 1) })
    expect(periodStart(weekly, 4)).toBe(at(2026, 3, 29))
    expect(periodIndexAt(weekly, at(2026, 3, 29))).toBe(4)
    expect(periodIndexAt(weekly, at(2026, 3, 28, 23))).toBe(3)
  })

  it('кінець розкладу: останній період - той, що містить дату `until`', () => {
    const s = schedule({ until: at(2026, 2, 10) })
    expect(lastPeriodIndex(s)).toBe(1)
    expect(dueFor(s, 'a', 1)).toBe(100_000)
    expect(dueFor(s, 'a', 2)).toBe(0)
    expect(lastPeriodIndex(schedule())).toBe(Number.POSITIVE_INFINITY)
  })

  it('історія суми: старі періоди лишаються за старою сумою', () => {
    const amounts = [
      { from: 0, amount: 100_000 },
      { from: 2, amount: 120_000 },
    ]
    expect(amountAt(amounts, 0)).toBe(100_000)
    expect(amountAt(amounts, 1)).toBe(100_000)
    expect(amountAt(amounts, 2)).toBe(120_000)
    expect(amountAt(amounts, 9)).toBe(120_000)
  })

  it('приклад вибору періодів для таблиці', () => {
    expect(visiblePeriods(9, 6)).toEqual([4, 5, 6, 7, 8, 9])
    expect(visiblePeriods(2, 6)).toEqual([0, 1, 2])
    expect(visiblePeriods(-1, 6)).toEqual([0])
  })
})

describe('журнал внесків (FIFO), список', () => {
  const state = (credit: number, s = schedule(), key = 'a') => {
    const ledger = buildLedger(s, key, credit, NOW)
    return { ledger, states: [0, 1, 2, 3, 4].map((k) => ledger.cellAt(k).state) }
  }

  it('нічого не внесено: минулі періоди прострочені, поточний очікується', () => {
    const { ledger, states } = state(0)
    expect(states).toEqual(['overdue', 'overdue', 'pending', 'future', 'future'])
    expect(ledger).toMatchObject({ current: 2, debt: 200_000, pending: 100_000, advance: 0 })
  })

  it('внесок закриває найстаріший період, залишок - частково наступний', () => {
    const { ledger, states } = state(150_000)
    expect(states).toEqual(['paid', 'partial', 'pending', 'future', 'future'])
    expect(ledger.cellAt(1)).toEqual({ state: 'partial', due: 100_000, paid: 50_000 })
    expect(ledger).toMatchObject({ debt: 50_000, pending: 100_000, advance: 0 })
  })

  it('усе до поточного сплачено', () => {
    const { ledger, states } = state(300_000)
    expect(states).toEqual(['paid', 'paid', 'paid', 'future', 'future'])
    expect(ledger).toMatchObject({ debt: 0, pending: 0, advance: 0 })
  })

  it('переплата іде наперед: майбутні періоди закриті, залишок - аванс', () => {
    const { ledger, states } = state(450_000)
    expect(states).toEqual(['paid', 'paid', 'paid', 'advance', 'partial'])
    expect(ledger.advance).toBe(150_000)
  })

  it('3000 одним платежем закривають три місяці', () => {
    const { states } = state(300_000)
    expect(states.slice(0, 3)).toEqual(['paid', 'paid', 'paid'])
  })

  it('новий учасник за минулі періоди не платить (since)', () => {
    const { ledger, states } = state(0, schedule({ members: { a: { since: 2 } } }))
    expect(states).toEqual(['na', 'na', 'pending', 'future', 'future'])
    expect(ledger.debt).toBe(0)
  })

  it('вихід з періоду (until): пізніші періоди не застосовуються', () => {
    const { ledger, states } = state(0, schedule({ members: { a: { until: 1 } } }))
    expect(states).toEqual(['overdue', 'overdue', 'na', 'na', 'na'])
    expect(ledger.debt).toBe(200_000)
  })

  it('власна сума учасника замінює загальну', () => {
    const s = schedule({ members: { a: { amount: 50_000 } } })
    expect(buildLedger(s, 'a', 0, NOW).debt).toBe(100_000)
    expect(buildLedger(s, 'b', 0, NOW).debt).toBe(200_000)
  })

  it('зміна загальної суми не переписує минулі періоди', () => {
    const s = schedule({
      amounts: [
        { from: 0, amount: 100_000 },
        { from: 2, amount: 120_000 },
      ],
    })
    // 220 000: січень 100 000, лютий 100 000, у березні (120 000) покрито 20 000.
    const ledger = buildLedger(s, 'a', 220_000, NOW)
    expect([0, 1, 2].map((k) => ledger.cellAt(k).state)).toEqual(['paid', 'paid', 'partial'])
    expect(ledger.cellAt(2)).toEqual({ state: 'partial', due: 120_000, paid: 20_000 })
    expect(ledger.pending).toBe(100_000)
  })

  it('до початку першого періоду все попереду, боргів немає', () => {
    const ledger = buildLedger(schedule(), 'a', 0, at(2025, 12, 1))
    expect(ledger.current).toBe(-1)
    expect(ledger.cellAt(0).state).toBe('future')
    expect(ledger.debt).toBe(0)
  })
})

describe('журнал внесків, діапазон (внесок бажаний)', () => {
  it('прострочених немає: минулі періоди без внеску - «пропущено», а поточний - «відкритий»', () => {
    const ledger = buildLedger(schedule(), '12', 0, NOW, true)
    expect([0, 1, 2].map((k) => ledger.cellAt(k).state)).toEqual(['missed', 'missed', 'open'])
    expect(ledger.debt).toBe(0)
  })

  it('внесене рахується так само: закриває періоди по черзі', () => {
    const ledger = buildLedger(schedule({ members: { '12': { since: 1 } } }), '12', 150_000, NOW, true)
    expect([0, 1, 2].map((k) => ledger.cellAt(k).state)).toEqual(['na', 'paid', 'partial'])
    expect(ledger.debt).toBe(0)
  })
})

describe('прогноз за планами', () => {
  const plan = (overrides: Partial<Plan> = {}): Plan => ({
    id: 'p1',
    description: 'Страхування',
    amount: { min: 2_000_000, max: 2_000_000 },
    window: { from: at(2026, 4, 1), to: at(2026, 4, 30, 23) },
    repeat: null,
    closed: 0,
    ...overrides,
  })
  // Чотири учасники повністю сплатили до поточного періоду включно.
  const paid = ['a', 'b', 'c', 'd'].map((key) => ({ key, credit: 300_000 }))
  const base = (overrides: Partial<Parameters<typeof forecast>[0]> = {}) =>
    forecast({ schedule: schedule(), participants: paid, plans: [plan()], balance: 1_200_000, now: NOW, ...overrides })

  it('грошей вистачає - провалу немає', () => {
    expect(base({ balance: 5_000_000 })).toEqual({ shortfall: 0, firstShortfallAt: null, suggestedExtra: null })
  })

  it('внески, що надійдуть до кінця вікна плану, враховуються', () => {
    // До 10 червня встигнуть надійти внески за квітень і травень: 1 200 000 + 800 000 - 2 000 000 = 0.
    const f = base({ plans: [plan({ window: { from: at(2026, 4, 1), to: at(2026, 6, 10) } })] })
    expect(f.shortfall).toBe(0)
  })

  it('провал: скільки не вистачає, коли, і скільки докинути кожному', () => {
    const f = base()
    expect(f.shortfall).toBe(800_000)
    expect(f.firstShortfallAt).toBe(at(2026, 4, 30, 23))
    // До 30 квітня завершиться лише березень (4 людини): 800 000 / 4 = 200 000 на людину.
    expect(f.suggestedExtra).toBe(200_000)
  })

  it('підказка покриває найгірший із кількох провалів', () => {
    const f = forecast({
      schedule: schedule(),
      participants: paid,
      balance: 0,
      now: NOW,
      plans: [
        plan({ id: 'a', amount: { min: 300_000, max: 300_000 }, window: { from: at(2026, 4, 1), to: at(2026, 4, 10) } }),
        plan({ id: 'b', amount: { min: 2_000_000, max: 2_000_000 }, window: { from: at(2026, 6, 1), to: at(2026, 6, 10) } }),
      ],
    })
    // 10 квітня: -300 000, капацитет 4 (березень) -> 75 000.
    // 10 червня: -300 000 + 400 000 + 400 000 - 2 000 000 = -1 500 000, капацитет 12 -> 125 000.
    expect(f.shortfall).toBe(1_500_000)
    expect(f.firstShortfallAt).toBe(at(2026, 4, 10))
    expect(f.suggestedExtra).toBe(125_000)
  })

  it('прострочений план рахується зараз, а недоплата за поточний період - очікуваним надходженням', () => {
    const late = plan({ amount: { min: 500_000, max: 500_000 }, window: { from: at(2026, 2, 1), to: at(2026, 2, 5) } })
    const f = forecast({ schedule: schedule(), participants: [{ key: 'a', credit: 200_000 }], plans: [late], balance: 100_000, now: NOW })
    // Зараз: 100 000 - 500 000 = -400 000 (внесками цей момент уже не виправити).
    // До кінця березня надійде недоплачений березень (100 000), але дефіцит -300 000 лишається;
    // його ще можна закрити внеском одного учасника за березень.
    expect(f.firstShortfallAt).toBe(NOW)
    expect(f.shortfall).toBe(400_000)
    expect(f.suggestedExtra).toBe(300_000)
  })

  it('закритий план у прогноз не входить', () => {
    expect(base({ plans: [plan({ closed: 1 })] }).shortfall).toBe(0)
  })

  it('повторюваний план: витрати щомісяця більші за внески - провал і підказка', () => {
    const rent = plan({ amount: { min: 500_000, max: 500_000 }, repeat: { period: { kind: 'month' }, until: at(2026, 9, 30) } })
    const f = base({ plans: [rent], balance: 0 })
    expect(f.shortfall).toBeGreaterThan(0)
    expect(f.suggestedExtra).toBeGreaterThan(0)
  })

  it('без планів прогнозувати нічого', () => {
    expect(base({ plans: [] })).toEqual({ shortfall: 0, firstShortfallAt: null, suggestedExtra: null })
  })
})
