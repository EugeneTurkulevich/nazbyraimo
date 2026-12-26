import { useEffect, useMemo, useState } from 'react'
import { formatUah, parseUah, splitEqual, type PurchaseDoc, type SocietyDoc, type SocietySlot } from '@zbyraika/shared'
import { api } from '../../api'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { MoneyField, Segmented, SelectField, TextField } from '../../ui/Inputs'
import { NewMember } from '../../ui/NewMember'
import { Sheet } from '../../ui/Sheet'

interface Props {
  open: boolean
  onClose: () => void
  society: SocietyDoc
  mine: SocietySlot
  /** Редагування власної покупки; без нього - нова. */
  editing?: PurchaseDoc | null
  /** Витрата спільного збору товариства (розділ 21): платником може бути й інша людина. */
  fund?: { id: string; title: string } | null
}

/** Копійки → текст для поля суми («12,50»). */
const toField = (kopiykas: number): string => (kopiykas / 100).toFixed(2).replace('.', ',').replace(/,00$/, '')

/**
 * Покупка (оплата) учасника: назва, сума, на кого поділити - порівну між обраними чи різними сумами. Частка платника
 * входить за замовчуванням. Боржникам нічого приймати не треба (рішення власника), а платник може змінити чи скасувати.
 * Для спільного збору (`fund`) це витрата збору: за замовчуванням ділиться на всіх, а платника можна вказати - кожен
 * вносить свою, але можна внести й за когось.
 */
export function PurchaseSheet({ open, onClose, society, mine, editing = null, fund = null }: Props) {
  const toast = useToast()
  const people = useMemo(() => society.slots.filter((slot) => slot.status !== 'left'), [society.slots])
  const isFund = Boolean(fund) || Boolean(editing?.fid)
  const [title, setTitle] = useState('')
  const [total, setTotal] = useState('')
  const [payerKey, setPayerKey] = useState(mine.key)
  const [mode, setMode] = useState<'equal' | 'amounts'>('equal')
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    if (editing) {
      setTitle(editing.title)
      setTotal(toField(editing.total))
      setPayerKey(editing.payerKey)
      setMode('amounts')
      setPicked(Object.fromEntries(Object.keys(editing.shares).map((key) => [key, true])))
      setAmounts(Object.fromEntries(Object.entries(editing.shares).map(([key, value]) => [key, toField(value)])))
    } else {
      setTitle('')
      setTotal('')
      setPayerKey(mine.key)
      setMode('equal')
      // Витрата спільного збору за замовчуванням ділиться на всіх; звичайна покупка - лише на платника, решту обирають.
      setPicked(isFund ? Object.fromEntries(people.map((slot) => [slot.key, true])) : { [mine.key]: true })
      setAmounts({})
    }
    // Склад не перераховуємо, поки вікно відкрите: це б скидало вибір користувача.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing, mine.key])

  const totalKop = parseUah(total)
  const keys = people.filter((slot) => picked[slot.key]).map((slot) => slot.key)
  const equal = totalKop !== null && mode === 'equal' ? splitEqual(totalKop, keys, payerKey) : null
  const typed = keys.map((key) => ({ key, amount: parseUah(amounts[key] ?? '') }))
  const typedSum = typed.reduce((sum, row) => sum + (row.amount ?? 0), 0)
  const others = keys.filter((key) => key !== payerKey)
  const valid =
    title.trim() !== '' &&
    totalKop !== null &&
    totalKop > 0 &&
    others.length > 0 &&
    (mode === 'equal' ? equal !== null : typed.every((row) => row.amount !== null && row.amount > 0) && typedSum === totalKop)

  const shareOf = (key: string): number | null => (mode === 'equal' ? (equal?.[key] ?? null) : (typed.find((row) => row.key === key)?.amount ?? null))
  const payerName = people.find((slot) => slot.key === payerKey)?.nick ?? '?'

  const submit = () => {
    if (totalKop === null) return
    const split =
      mode === 'equal'
        ? ({ mode: 'equal', keys } as const)
        : ({ mode: 'amounts', shares: typed.map((row) => ({ key: row.key, amount: row.amount as number })) } as const)
    setBusy(true)
    const request = editing
      ? api.purchaseUpdate({ sid: society.id, pid: editing.id, title: title.trim(), total: totalKop, split })
      : api.purchaseAdd({ sid: society.id, title: title.trim(), total: totalKop, split, ...(fund ? { fid: fund.id, payerKey } : {}) })
    request
      .then(() => {
        toast.show(editing ? (isFund ? 'Витрату змінено, позиції перераховано' : 'Покупку змінено, борги перераховано') : isFund ? 'Витрату додано' : 'Покупку додано', 'success')
        onClose()
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  const noun = isFund ? 'витрату' : 'покупку'
  return (
    <Sheet open={open} onClose={onClose} title={editing ? (isFund ? 'Змінити витрату' : 'Змінити покупку') : isFund ? 'Нова витрата' : 'Нова покупка'}>
      <div className="stack-lg">
        <p className="muted small">
          {isFund
            ? `Витрата ${fund ? `збору «${fund.title}»` : 'спільного збору'}: тому, хто заплатив, повертають гроші ті, на кого її поділено. Кожен вносить свою, але можна внести й за когось. Зміна чи скасування перераховує позиції й борги.`
            : 'Ви заплатили за все, а інші винні вам свої частки. Їм нічого підтверджувати не треба; зміна чи скасування перераховує борги.'}
        </p>
        <TextField label={isFund ? 'За що (наприклад, «заправив авто»)' : 'Що купили'} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} autoFocus />
        {isFund && !editing && (
          <SelectField label="Хто заплатив" value={payerKey} onChange={(event) => setPayerKey(event.target.value)}>
            {people.map((slot) => (
              <option key={slot.key} value={slot.key}>
                {slot.key === mine.key ? `Я (${slot.nick})` : slot.nick}
                {slot.status === 'named' ? ' · ще без акаунта' : ''}
              </option>
            ))}
          </SelectField>
        )}
        <MoneyField label={isFund ? 'Скільки заплачено, ₴' : 'Скільки заплатили, ₴'} value={total} onChange={setTotal} />
        {!editing && (
          <Segmented
            label="Як поділити"
            value={mode}
            options={[
              { value: 'equal', label: 'Порівну' },
              { value: 'amounts', label: 'Різні суми' },
            ]}
            onChange={setMode}
          />
        )}
        <div className="stack" style={{ gap: 6 }}>
          <span className="label">На кого {mode === 'equal' ? 'ділимо' : 'розписуємо'}</span>
          <div className="card card-flush list">
            {people.map((slot) => {
              const on = picked[slot.key] === true
              const share = on ? shareOf(slot.key) : null
              return (
                <div key={slot.key} className="list-row" style={{ gap: 10 }}>
                  <label className="row grow" style={{ gap: 10, minWidth: 0 }}>
                    <input type="checkbox" checked={on} onChange={() => setPicked((current) => ({ ...current, [slot.key]: !on }))} />
                    <span className="truncate">
                      {slot.nick}
                      {slot.key === mine.key ? ' (я)' : slot.status === 'named' ? ' · ще без акаунта' : ''}
                      {slot.key === payerKey && payerKey !== mine.key ? ' · платник' : ''}
                    </span>
                  </label>
                  {on && mode === 'amounts' ? (
                    <div style={{ width: 110 }}>
                      <MoneyField label="" value={amounts[slot.key] ?? ''} onChange={(value) => setAmounts((current) => ({ ...current, [slot.key]: value }))} />
                    </div>
                  ) : (
                    on && share !== null && <span className="small muted">{formatUah(share)}</span>
                  )}
                </div>
              )
            })}
          </div>
          <NewMember societyId={society.id} onAdded={(member) => setPicked((current) => ({ ...current, [member.key]: true }))} />
        </div>
        {mode === 'amounts' && totalKop !== null && (
          <p className={typedSum === totalKop ? 'field-hint' : 'field-error'}>
            Розписано {formatUah(typedSum)} із {formatUah(totalKop)}
          </p>
        )}
        {others.length === 0 && <p className="field-hint">Оберіть хоча б одну людину, крім {isFund && payerKey !== mine.key ? payerName : 'себе'}: інакше боргу не виникає.</p>}
        <Button block loading={busy} disabled={!valid} onClick={submit}>
          {editing ? 'Зберегти зміни' : `Додати ${noun}`}
        </Button>
      </div>
    </Sheet>
  )
}
