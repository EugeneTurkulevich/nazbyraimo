import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fromKyiv, type Plan, type Schedule } from '@zbyraika/shared'
import { ForecastCard } from './ForecastCard'
import { PeriodMatrix } from './PeriodMatrix'

afterEach(cleanup)

const at = (y: number, m: number, d: number, h = 0) => fromKyiv({ y, m, d, h, mi: 0, s: 0 })
const NOW = at(2026, 3, 10)

const schedule: Schedule = {
  period: { kind: 'month' },
  anchor: at(2026, 1, 1),
  until: null,
  amounts: [{ from: 0, amount: 100_000 }],
  members: {},
}

describe('PeriodMatrix', () => {
  const rows = [
    { key: 'a', name: 'Оля', credit: 300_000 },
    { key: 'b', name: 'Іван', credit: 0 },
  ]

  it('боржники зверху, стан кожної клітинки доступний скрінрідеру', () => {
    render(<PeriodMatrix schedule={schedule} rows={rows} voluntary={false} size={2} now={NOW} />)
    const names = screen.getAllByRole('rowheader').map((th) => th.textContent)
    expect(names).toEqual(['Іван', 'Оля'])
    // Іван: два прострочені періоди й поточний очікується; Оля: усе сплачено.
    expect(screen.getAllByLabelText(/Іван, .*: Прострочено/)).toHaveLength(2)
    expect(screen.getAllByLabelText(/Іван, .*: Очікується/)).toHaveLength(1)
    expect(screen.getAllByLabelText(/Оля, .*: Сплачено/)).toHaveLength(3)
  })

  it('підсумок у рядку: борг з мінусом або позначка «усе гаразд»', () => {
    render(<PeriodMatrix schedule={schedule} rows={rows} voluntary={false} size={2} now={NOW} />)
    expect(screen.getByText(/^−/).textContent).toContain('2')
    expect(screen.getAllByText('✓').length).toBeGreaterThan(0)
  })

  it('діапазон: прострочених немає, показано, скільки беруть участь', () => {
    render(<PeriodMatrix schedule={schedule} rows={[rows[1]!]} voluntary size={10} now={NOW} />)
    expect(screen.queryAllByLabelText(/Прострочено/)).toHaveLength(0)
    expect(screen.getAllByLabelText(/Без внеску/).length).toBeGreaterThan(0)
    expect(screen.getByText(/Беруть участь: 1 з 10/)).toBeTruthy()
  })

  it('адмін: дотик по клітинці повертає рядок і клітинку', () => {
    const onCell = vi.fn()
    render(<PeriodMatrix schedule={schedule} rows={rows} voluntary={false} size={2} now={NOW} onCell={onCell} />)
    fireEvent.click(screen.getAllByLabelText(/Іван, .*: Очікується/)[0]!)
    expect(onCell).toHaveBeenCalledTimes(1)
    expect(onCell.mock.calls[0]?.[0]).toMatchObject({ key: 'b' })
    expect(onCell.mock.calls[0]?.[2]).toMatchObject({ state: 'pending', due: 100_000 })
  })

  it('свій рядок виділено, а коли внесків ще немає - пояснення', () => {
    const { container, rerender } = render(<PeriodMatrix schedule={schedule} rows={rows} voluntary={false} size={2} now={NOW} myKey="a" />)
    expect(container.querySelectorAll('tr.mine')).toHaveLength(1)
    rerender(<PeriodMatrix schedule={schedule} rows={[]} voluntary size={10} now={NOW} />)
    expect(screen.getByText('Ще ніхто не вносив.')).toBeTruthy()
  })
})

describe('ForecastCard', () => {
  const plan: Plan = {
    id: 'p1',
    description: 'Страхування',
    amount: { min: 2_000_000, max: 2_000_000 },
    window: { from: at(2026, 4, 1), to: at(2026, 4, 30, 23) },
    repeat: null,
    closed: 0,
  }
  const participants = ['a', 'b', 'c', 'd'].map((key) => ({ key, credit: 300_000 }))

  it('грошей не вистачає: скільки, коли і скільки докинути кожному (орієнтир)', () => {
    render(<ForecastCard schedule={schedule} participants={participants} plans={[plan]} balance={1_200_000} now={NOW} />)
    expect(screen.getByText(/Може не вистачити/)).toBeTruthy()
    expect(screen.getByText(/уже до/)).toBeTruthy()
    expect(screen.getByText(/Це орієнтир, а не обов’язок/)).toBeTruthy()
  })

  it('грошей вистачає', () => {
    render(<ForecastCard schedule={schedule} participants={participants} plans={[plan]} balance={5_000_000} now={NOW} />)
    expect(screen.getByText('За планами грошей вистачає')).toBeTruthy()
  })

  it('без планів чи без учасників нічого не показує', () => {
    const { container, rerender } = render(<ForecastCard schedule={schedule} participants={participants} plans={[]} balance={0} now={NOW} />)
    expect(container.innerHTML).toBe('')
    rerender(<ForecastCard schedule={schedule} participants={[]} plans={[plan]} balance={0} now={NOW} />)
    expect(container.innerHTML).toBe('')
  })
})
