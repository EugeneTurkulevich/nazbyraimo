import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { closeNextOccurrence, isPlanFinished, parseUah, type FundraiserDoc, type Plan } from '@zbyraika/shared'
import { api } from '../../api'
import { fromKyivInputDate, toKyivInputDate } from '../../lib/format'
import { useNow } from '../../lib/useNow'
import { invalidateDoc } from '../../lib/useDoc'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { Empty } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { MoneyField, Segmented, Switch, TextField } from '../../ui/Inputs'
import { listContainer, listItem } from '../../ui/Layout'
import { PlanSummary } from '../../ui/PlanSummary'
import { Sheet } from '../../ui/Sheet'

type RepeatKind = 'none' | 'month' | 'days'

interface PlanSheetProps {
  /** null - закрито; 'new' - новий план; інакше редагуємо цей. */
  target: Plan | 'new' | null
  busy: boolean
  onClose: () => void
  onSave: (plan: Omit<Plan, 'id'> & { id?: string }) => void
}

function PlanSheet({ target, busy, onClose, onSave }: PlanSheetProps) {
  const today = toKyivInputDate(Date.now())
  const [description, setDescription] = useState('')
  const [min, setMin] = useState('')
  const [max, setMax] = useState('')
  const [range, setRange] = useState(false)
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [repeatKind, setRepeatKind] = useState<RepeatKind>('none')
  const [days, setDays] = useState('14')
  const [hasUntil, setHasUntil] = useState(false)
  const [until, setUntil] = useState(today)

  useEffect(() => {
    if (target === null) return
    if (target === 'new') {
      setDescription('')
      setMin('')
      setMax('')
      setRange(false)
      setFrom(today)
      setTo(today)
      setRepeatKind('none')
      setDays('14')
      setHasUntil(false)
      setUntil(today)
      return
    }
    setDescription(target.description)
    setMin(String(target.amount.min / 100))
    setMax(String(target.amount.max / 100))
    setRange(target.amount.min !== target.amount.max)
    setFrom(toKyivInputDate(target.window.from))
    setTo(toKyivInputDate(target.window.to))
    setRepeatKind(target.repeat ? target.repeat.period.kind : 'none')
    setDays(target.repeat?.period.kind === 'days' ? String(target.repeat.period.days) : '14')
    setHasUntil(target.repeat?.until != null)
    setUntil(toKyivInputDate(target.repeat?.until ?? Date.now()))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target])

  const minKop = parseUah(min)
  const maxKop = range ? parseUah(max) : minKop
  const daysNum = Number(days)
  const amountOk = minKop !== null && minKop > 0 && maxKop !== null && maxKop >= minKop
  const datesOk = from !== '' && to !== '' && to >= from
  const repeatOk = repeatKind !== 'days' || (Number.isInteger(daysNum) && daysNum >= 1 && daysNum <= 366)
  const untilOk = repeatKind === 'none' || !hasUntil || (until !== '' && until >= from)
  const valid = description.trim().length > 0 && amountOk && datesOk && repeatOk && untilOk

  const submit = () => {
    if (!valid || minKop === null || maxKop === null) return
    const existing = target !== 'new' && target !== null ? target : null
    onSave({
      ...(existing ? { id: existing.id } : {}),
      description: description.trim(),
      amount: { min: minKop, max: maxKop },
      window: { from: fromKyivInputDate(from, false), to: fromKyivInputDate(to, true) },
      repeat:
        repeatKind === 'none'
          ? null
          : {
              period: repeatKind === 'month' ? { kind: 'month' } : { kind: 'days', days: daysNum },
              until: hasUntil ? fromKyivInputDate(until, true) : null,
            },
      // Змінений план лишає вже закриті повторення; новий починає з нуля.
      closed: existing?.closed ?? 0,
    })
  }

  return (
    <Sheet open={target !== null} onClose={onClose} title={target === 'new' ? 'Новий план' : 'План'}>
      <div className="stack-lg">
        <TextField label="Що плануємо" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={200} placeholder="Наприклад, «Заміна шин»" autoFocus />
        <MoneyField label={range ? 'Сума від, ₴' : 'Сума, ₴'} value={min} onChange={setMin} />
        <Switch checked={range} onChange={setRange} label="Діапазон сум" description="Коли точна сума ще невідома: у запас піде верхня межа" />
        {range && <MoneyField label="Сума до, ₴" value={max} onChange={setMax} error={min !== '' && max !== '' && !amountOk ? 'Верхня межа має бути не меншою за нижню' : null} />}
        {/* Дві колонки, що стискаються: date-поля мають власну мінімальну ширину й інакше виїжджають за край листа. */}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 12 }}>
          <TextField label="Відколи треба" type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
          <TextField label="До коли" type="date" value={to} min={from} onChange={(event) => setTo(event.target.value)} />
        </div>
        <p className="field-hint">У запас під плани план входить повністю з дати «відколи» і лишається там, доки його не позначено виконаним.</p>
        <Segmented
          label="Повторювати"
          value={repeatKind}
          options={[
            { value: 'none', label: 'Ні' },
            { value: 'month', label: 'Щомісяця' },
            { value: 'days', label: 'Кожні N днів' },
          ]}
          onChange={setRepeatKind}
        />
        {repeatKind === 'days' && <TextField label="Кількість днів" inputMode="numeric" value={days} onChange={(event) => setDays(event.target.value.replace(/\D/g, ''))} error={repeatOk ? null : 'Від 1 до 366'} />}
        {repeatKind !== 'none' && (
          <>
            <Switch checked={hasUntil} onChange={setHasUntil} label="Повторювати до дати" description="Без дати повторення тривають, доки план не видалено" />
            {hasUntil && <TextField label="Останнє повторення починається не пізніше" type="date" value={until} min={from} onChange={(event) => setUntil(event.target.value)} />}
          </>
        )}
        <Button block loading={busy} disabled={!valid} onClick={submit}>
          Зберегти план
        </Button>
      </div>
    </Sheet>
  )
}

export function PlansTab({ f }: { f: FundraiserDoc }) {
  const toast = useToast()
  const now = useNow()
  const plans = f.plans ?? []
  const [target, setTarget] = useState<Plan | 'new' | null>(null)
  const [busy, setBusy] = useState(false)

  /** Зберігає весь масив планів (сервер призначає id новим). */
  const persist = async (next: Array<Omit<Plan, 'id'> & { id?: string }>, message: string): Promise<boolean> => {
    setBusy(true)
    try {
      await api.fundraiserUpdate({ fid: f.id, patch: { plans: next } })
      invalidateDoc(`fundraisers/${f.id}/views/public`, `fundraisers/${f.id}/views/participants`)
      toast.show(message, 'success')
      return true
    } catch (e) {
      toast.error(e)
      return false
    } finally {
      setBusy(false)
    }
  }

  const save = async (plan: Omit<Plan, 'id'> & { id?: string }) => {
    const next = plan.id ? plans.map((p) => (p.id === plan.id ? { ...plan, id: p.id } : p)) : [...plans, plan]
    if (await persist(next, plan.id ? 'План змінено' : 'План додано')) setTarget(null)
  }

  const reserveMode = f.target.mode === 'cover_reserve'

  return (
    <div className="stack-lg">
      <section className="card stack">
        <div className="row-between">
          <h2>Плани</h2>
          <Button size="sm" onClick={() => setTarget('new')}>
            <Icon name="plus" size={18} /> Додати
          </Button>
        </div>
        <p className="muted small">
          Заплановані витрати: що, скільки (точно чи від–до) і на які дати. План можна повторювати.
          {reserveMode ? ' У цьому зборі плани формують запас: його видно в огляді.' : ' Запас під плани рахується в режимі «покрити витрати + запас» (вкладка «Налаштування»).'}
        </p>
      </section>

      {plans.length === 0 ? (
        <Empty icon="calendar" title="Планів ще немає" text="Додайте першу заплановану витрату, наприклад «Заміна шин: 8–12 тис. у лютому»." />
      ) : (
        <motion.div className="stack" variants={listContainer} initial="hidden" animate="show">
          {plans.map((plan) => (
            <motion.div key={plan.id} className="card stack" variants={listItem}>
              <PlanSummary plan={plan} now={now} />
              <div className="row" style={{ flexWrap: 'wrap' }}>
                {!isPlanFinished(plan) && (
                  <Button size="sm" className="grow" loading={busy} onClick={() => void persist(plans.map((p) => (p.id === plan.id ? closeNextOccurrence(p) : p)), 'Позначено виконаним')}>
                    <Icon name="check" size={18} /> Виконано
                  </Button>
                )}
                <Button size="sm" variant="secondary" className="grow" onClick={() => setTarget(plan)}>
                  <Icon name="edit" size={18} /> Змінити
                </Button>
                <ConfirmButton size="sm" label={<Icon name="trash" size={18} />} confirmLabel="Точно?" aria-label="Видалити план" onConfirm={() => void persist(plans.filter((p) => p.id !== plan.id), 'План видалено')} />
              </div>
            </motion.div>
          ))}
        </motion.div>
      )}

      <PlanSheet target={target} busy={busy} onClose={() => setTarget(null)} onSave={(plan) => void save(plan)} />
    </div>
  )
}
