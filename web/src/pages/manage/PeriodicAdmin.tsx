import { useEffect, useState } from 'react'
import { amountAt, audienceItems, formatUah, parseUah, periodIndexAt, periodStart, type FundraiserDoc } from '@zbyraika/shared'
import { api } from '../../api'
import { fromKyivInputDate, periodLabel, toKyivInputDate } from '../../lib/format'
import { invalidateDoc } from '../../lib/useDoc'
import { useNow } from '../../lib/useNow'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { Chip } from '../../ui/Feedback'
import { MoneyField, Switch, TextField } from '../../ui/Inputs'
import { PeriodMatrix, type MatrixRow } from '../../ui/PeriodMatrix'
import { Sheet } from '../../ui/Sheet'
import { AddPaymentSheet } from './sheets'

const totalOf = (entry: { shown: number; hidden: number } | undefined) => (entry ? entry.shown + entry.hidden : 0)

/** Адмін бачить усе внесене, зокрема й приховані внески, що лишились від часів до періодичності. */
export function matrixRows(f: FundraiserDoc): MatrixRow[] {
  const audience = f.audience
  if (!audience) return []
  if (audience.kind === 'list') {
    return audienceItems(audience).map((item) => ({ key: item.key, name: item.name, credit: totalOf(f.totals.byKey[item.key]) }))
  }
  return Object.entries(f.totals.byKey)
    .filter(([, entry]) => totalOf(entry) > 0)
    .map(([key, entry]) => ({ key, name: entry.name, credit: totalOf(entry) }))
    .sort((a, b) => Number(a.key) - Number(b.key))
}

function TermsSheet({ f, row, onClose }: { f: FundraiserDoc; row: MatrixRow | null; onClose: () => void }) {
  const toast = useToast()
  const now = useNow()
  const rec = f.recurring
  const [amount, setAmount] = useState('')
  const [hasUntil, setHasUntil] = useState(false)
  const [until, setUntil] = useState('')
  const [busy, setBusy] = useState(false)
  const member = row && rec ? rec.members[row.key] : undefined

  useEffect(() => {
    if (!row || !rec) return
    const m = rec.members[row.key]
    setAmount(m?.amount ? String(m.amount / 100) : '')
    setHasUntil(m?.until !== undefined)
    setUntil(toKyivInputDate(m?.until !== undefined ? periodStart(rec, m.until + 1) - 1 : now))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row?.key])

  if (!row || !rec) return <Sheet open={false} onClose={onClose} title="Умови учасника">{null}</Sheet>
  const kopiykas = amount.trim() === '' ? null : parseUah(amount)
  const valid = (amount.trim() === '' || (kopiykas !== null && kopiykas > 0)) && (!hasUntil || until !== '')

  const submit = () => {
    setBusy(true)
    api
      .participantSet({ fid: f.id, key: row.key, amount: kopiykas, until: hasUntil ? fromKyivInputDate(until, true) : null })
      .then(() => {
        invalidateDoc(`fundraisers/${f.id}/views/public`, `fundraisers/${f.id}/views/participants`)
        toast.show('Умови учасника збережено', 'success')
        onClose()
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={row !== null} onClose={onClose} title={row.name}>
      <div className="stack-lg">
        <p className="muted small">
          Бере участь з періоду: <strong>{periodLabel(rec, member?.since ?? 0, now)}</strong>. Загальна сума: {formatUah(amountAt(rec.amounts, Math.max(periodIndexAt(rec, now), 0)))}.
        </p>
        <MoneyField label="Власна сума за період, ₴" value={amount} onChange={setAmount} hint="Порожнє поле - загальна сума" />
        <Switch checked={hasUntil} onChange={setHasUntil} label="Бере участь до дати" description="Після цієї дати внески за наступні періоди не вимагаються" />
        {hasUntil && <TextField label="Остання дата участі" type="date" value={until} onChange={(event) => setUntil(event.target.value)} />}
        <Button block loading={busy} disabled={!valid} onClick={submit}>
          Зберегти
        </Button>
      </div>
    </Sheet>
  )
}

/** Таблиця внесків по періодах для адміна: дотик по клітинці додає внесок, по імені відкриває умови учасника. */
export function PeriodicAdmin({ f }: { f: FundraiserDoc }) {
  const now = useNow()
  const [pay, setPay] = useState<{ participantKey: string; amount: number } | null>(null)
  const [terms, setTerms] = useState<MatrixRow | null>(null)
  const rec = f.recurring
  const audience = f.audience
  if (!rec || !audience) return null
  const list = audience.kind === 'list'
  const current = periodIndexAt(rec, now)

  return (
    <section className="card stack">
      <div className="row-between">
        <h2>Внески по періодах</h2>
        <Chip>
          {rec.period.kind === 'month' ? 'щомісяця' : `кожні ${rec.period.days} дн.`}, {formatUah(amountAt(rec.amounts, Math.max(current, 0)))}
        </Chip>
      </div>
      <p className="muted small">
        Дотик по клітинці додає внесок за цей період{list ? ', по імені - власна сума й вихід учасника' : ''}.
        {list ? ' Внесок обов’язковий: прострочені періоди видно як борг.' : ' Внесок бажаний, але не обов’язковий: боргів немає.'}
      </p>
      <PeriodMatrix
        schedule={rec}
        rows={matrixRows(f)}
        voluntary={!list}
        size={list ? audience.items.length : audience.max - audience.min + 1}
        now={now}
        onCell={(row, _period, cell) => setPay({ participantKey: row.key, amount: Math.max(cell.due - cell.paid, 0) || cell.due })}
        onRow={list ? setTerms : undefined}
      />
      <AddPaymentSheet open={pay !== null} f={f} onClose={() => setPay(null)} onDone={() => undefined} prefill={pay} />
      <TermsSheet f={f} row={terms} onClose={() => setTerms(null)} />
    </section>
  )
}
