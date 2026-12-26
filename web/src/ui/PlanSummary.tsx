import { formatUah, isPlanFinished, openOccurrences, type Plan } from '@zbyraika/shared'
import { formatDateShort, plural } from '../lib/format'
import { Chip } from './Feedback'

export function planAmountText(plan: Plan): string {
  const { min, max } = plan.amount
  return min === max ? formatUah(max) : `${formatUah(min)} – ${formatUah(max)}`
}

export function repeatText(plan: Plan): string | null {
  if (!plan.repeat) return null
  const { period } = plan.repeat
  return period.kind === 'month' ? 'щомісяця' : `кожні ${period.days} ${plural(period.days, ['день', 'дні', 'днів'])}`
}

/** Однодобове вікно показуємо однією датою. */
const windowText = (from: number, to: number) => {
  const start = formatDateShort(from)
  const end = formatDateShort(to)
  return start === end ? start : `${start} – ${end}`
}

/** Один план: опис, сума, найближче повторення з його станом. Спільний для публічної сторінки й керування. */
export function PlanSummary({ plan, now }: { plan: Plan; now: number }) {
  const finished = isPlanFinished(plan)
  const open = openOccurrences(plan, now)
  const first = open[0]
  const overdue = open.filter((o) => o.state === 'overdue').length
  const moreOverdue = first?.state === 'overdue' ? overdue - 1 : overdue
  const repeat = repeatText(plan)

  return (
    <div className="stack" style={{ gap: 6, minWidth: 0 }}>
      <div className="row-between" style={{ alignItems: 'flex-start', gap: 10 }}>
        <strong style={{ overflowWrap: 'anywhere' }}>{plan.description}</strong>
        <span className="num" style={{ whiteSpace: 'nowrap', fontWeight: 700 }}>
          {planAmountText(plan)}
        </span>
      </div>
      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
        {finished ? (
          <Chip tone="success" icon="check">Виконано</Chip>
        ) : (
          first && (
            <Chip tone={first.state === 'overdue' ? 'danger' : first.state === 'due' ? 'warning' : 'info'} icon="calendar">
              {first.state === 'overdue' ? 'Прострочено' : first.state === 'due' ? 'Зараз' : 'Попереду'}: {windowText(first.from, first.to)}
            </Chip>
          )
        )}
        {moreOverdue > 0 && <Chip tone="danger">ще {moreOverdue} прострочених</Chip>}
        {repeat && <Chip>{repeat}</Chip>}
      </div>
    </div>
  )
}
