import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { fromKyiv, type Plan } from '@zbyraika/shared'
import { CoverStatus } from './CoverStatus'
import { PlanSummary, planAmountText, repeatText } from './PlanSummary'

afterEach(cleanup)

const at = (y: number, m: number, d: number) => fromKyiv({ y, m, d, h: 12, mi: 0, s: 0 })

describe('CoverStatus', () => {
  it('баланс від’ємний: потрібно докинути, з орієнтиром, якщо відомий розмір словника', () => {
    render(<CoverStatus balance={-30_000} reserve={0} audienceSize={4} />)
    expect(screen.getByText(/Потрібно докинути/)).toBeTruthy()
    expect(screen.getByText(/Орієнтир/)).toBeTruthy()
    expect(screen.getByText(/вирішуєте самі/)).toBeTruthy()
  })

  it('без словника орієнтира немає', () => {
    render(<CoverStatus balance={-30_000} reserve={0} audienceSize={null} />)
    expect(screen.queryByText(/Орієнтир/)).toBeNull()
  })

  it('баланс не від’ємний і запасу немає: витрати покрито', () => {
    render(<CoverStatus balance={0} reserve={0} audienceSize={4} />)
    expect(screen.getByText(/Витрати покрито/)).toBeTruthy()
    expect(screen.queryByText(/Орієнтир/)).toBeNull()
  })

  it('баланс додатний, але нижче запасу: не вистачає до запасу', () => {
    render(<CoverStatus balance={10_000} reserve={50_000} audienceSize={null} />)
    expect(screen.getByText(/Не вистачає до запасу/)).toBeTruthy()
    expect(screen.getByText(/Запас під плани:/)).toBeTruthy()
  })

  it('запас є: так і сказано', () => {
    render(<CoverStatus balance={60_000} reserve={50_000} audienceSize={null} />)
    expect(screen.getByText(/Запас під плани є/)).toBeTruthy()
  })
})

describe('PlanSummary', () => {
  const plan = (overrides: Partial<Plan> = {}): Plan => ({
    id: 'p1',
    description: 'Заміна шин',
    amount: { min: 800_000, max: 1_200_000 },
    window: { from: at(2026, 3, 10), to: at(2026, 3, 20) },
    repeat: null,
    closed: 0,
    ...overrides,
  })

  it('до вікна - «Попереду», у вікні - «Зараз», після - «Прострочено»', () => {
    const { rerender } = render(<PlanSummary plan={plan()} now={at(2026, 3, 1)} />)
    expect(screen.getByText(/Попереду:/)).toBeTruthy()
    rerender(<PlanSummary plan={plan()} now={at(2026, 3, 15)} />)
    expect(screen.getByText(/Зараз:/)).toBeTruthy()
    rerender(<PlanSummary plan={plan()} now={at(2026, 4, 15)} />)
    expect(screen.getByText(/Прострочено:/)).toBeTruthy()
  })

  it('виконаний план позначений, повторюваний показує повторення і кількість прострочених', () => {
    const { rerender } = render(<PlanSummary plan={plan({ closed: 1 })} now={at(2026, 4, 15)} />)
    expect(screen.getByText('Виконано')).toBeTruthy()
    rerender(<PlanSummary plan={plan({ repeat: { period: { kind: 'month' }, until: null } })} now={at(2026, 6, 15)} />)
    expect(screen.getByText('щомісяця')).toBeTruthy()
    expect(screen.getByText(/ще 2 прострочених/)).toBeTruthy()
  })

  it('суми: фіксована й діапазон; повторення: місяць і кількість днів', () => {
    expect(planAmountText(plan({ amount: { min: 5_000, max: 5_000 } }))).not.toContain('–')
    expect(planAmountText(plan())).toContain('–')
    expect(repeatText(plan())).toBeNull()
    expect(repeatText(plan({ repeat: { period: { kind: 'days', days: 14 }, until: null } }))).toBe('кожні 14 днів')
    expect(repeatText(plan({ repeat: { period: { kind: 'days', days: 2 }, until: null } }))).toBe('кожні 2 дні')
  })
})
