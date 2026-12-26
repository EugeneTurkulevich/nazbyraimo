import { useMemo } from 'react'
import { buildLedger, formatUah, periodIndexAt, visiblePeriods, type Cell, type CellState, type Schedule } from '@zbyraika/shared'
import { periodLabel } from '../lib/format'

export interface MatrixRow {
  key: string
  name: string
  /** Внесено сумарно (копійки). */
  credit: number
}

const SYMBOL: Record<CellState, string> = { paid: '✓', advance: '✓', partial: '◐', pending: '○', open: '○', overdue: '!', future: '·', missed: '–', na: '' }
const LABEL: Record<CellState, string> = {
  paid: 'Сплачено',
  advance: 'Сплачено наперед',
  partial: 'Частково',
  pending: 'Очікується',
  open: 'Можна внести',
  overdue: 'Прострочено',
  future: 'Попереду',
  missed: 'Без внеску',
  na: 'Не бере участі',
}

interface PeriodMatrixProps {
  schedule: Schedule
  rows: MatrixRow[]
  /** Діапазон: внесок бажаний, а не обов'язковий. */
  voluntary: boolean
  /** Кількість позицій словника. */
  size: number
  now: number
  /** Рядок поточного користувача (виділяється). */
  myKey?: string | null
  /** Адмін: дотик по клітинці. */
  onCell?: (row: MatrixRow, period: number, cell: Cell) => void
  /** Адмін: дотик по імені. */
  onRow?: (row: MatrixRow) => void
  columns?: number
}

/** Таблиця «людина × період»: останні періоди зі станом кожної клітинки і підсумком у рядку. */
export function PeriodMatrix({ schedule, rows, voluntary, size, now, myKey = null, onCell, onRow, columns = 6 }: PeriodMatrixProps) {
  const current = periodIndexAt(schedule, now)
  const periods = useMemo(() => visiblePeriods(current, columns), [current, columns])
  const entries = useMemo(
    () =>
      rows
        .map((row) => ({ row, ledger: buildLedger(schedule, row.key, row.credit, now, voluntary) }))
        // Боржники зверху (стабільне сортування зберігає порядок словника для решти).
        .sort((a, b) => b.ledger.debt - a.ledger.debt),
    [rows, schedule, now, voluntary],
  )

  if (rows.length === 0) return <p className="muted small">Ще ніхто не вносив.</p>

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="matrix-wrap">
        <table className="matrix">
          <thead>
            <tr>
              <th className="matrix-name" scope="col">
                &nbsp;
              </th>
              {periods.map((k) => (
                <th key={k} scope="col" data-current={k === current}>
                  {periodLabel(schedule, k, now)}
                </th>
              ))}
              <th scope="col">{voluntary ? 'Внесено' : 'Баланс'}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map(({ row, ledger }) => (
              <tr key={row.key} className={row.key === myKey ? 'mine' : undefined}>
                <th className="matrix-name" scope="row" title={row.name}>
                  {onRow ? (
                    <button type="button" onClick={() => onRow(row)} style={{ all: 'unset', cursor: 'pointer' }}>
                      {row.name}
                    </button>
                  ) : (
                    row.name
                  )}
                </th>
                {periods.map((k) => {
                  const cell = ledger.cellAt(k)
                  const label = `${row.name}, ${periodLabel(schedule, k, now)}: ${LABEL[cell.state]}`
                  return (
                    <td key={k}>
                      {onCell && cell.state !== 'na' ? (
                        <button type="button" className="matrix-cell" data-state={cell.state} aria-label={label} onClick={() => onCell(row, k, cell)}>
                          {SYMBOL[cell.state]}
                        </button>
                      ) : (
                        <span className="matrix-cell" data-state={cell.state} role="img" aria-label={label}>
                          {SYMBOL[cell.state]}
                        </span>
                      )}
                    </td>
                  )
                })}
                <td>
                  {voluntary ? (
                    <span className="matrix-sum">{formatUah(row.credit)}</span>
                  ) : ledger.debt > 0 ? (
                    <span className="matrix-sum debt">−{formatUah(ledger.debt)}</span>
                  ) : ledger.advance > 0 ? (
                    <span className="matrix-sum ok">+{formatUah(ledger.advance)}</span>
                  ) : (
                    <span className="matrix-sum ok">✓</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {voluntary && (
        <p className="small muted">
          Беруть участь: {rows.length} з {size}. Внесок бажаний, але не обов’язковий.
        </p>
      )}
      <p className="small faint">✓ сплачено · ◐ частково · ○ очікується · ! прострочено</p>
    </div>
  )
}
