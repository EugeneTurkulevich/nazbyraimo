import { collection, getDocs, limit, query, where } from 'firebase/firestore'
import { motion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import {
  REPEAT_PAYMENT_REASON,
  audienceItems,
  formatUah,
  matchAudienceKey,
  parseUah,
  type CollectionBankItemDoc,
  type Donor,
  type FundraiserDoc,
} from '@zbyraika/shared'
import { api } from '../../api'
import { db } from '../../firebase'
import { DONOR_LABELS } from '../../i18n/uk'
import { invalidateDoc } from '../../lib/useDoc'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { Chip, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { MoneyField, Segmented, SelectField, Switch, TextField } from '../../ui/Inputs'
import { NewMember } from '../../ui/NewMember'
import { ReceiptBlock } from '../../ui/ReceiptBlock'

/** Скільки зборів показуємо в розподілі (власні активні збори). */
const MAX_FUNDS = 100

interface Row {
  selected: boolean
  amount: string
  key: string | null
}

const emptyRow: Row = { selected: false, amount: '', key: null }

/** Власні активні збори. Читається лише коли форму відкрито. */
function useOwnActiveFunds(uid: string | undefined) {
  const [state, setState] = useState<{ items: FundraiserDoc[]; loading: boolean; failed: boolean }>({ items: [], loading: true, failed: false })
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    if (!uid) return
    let cancelled = false
    void getDocs(query(collection(db, 'fundraisers'), where('ownerUid', '==', uid), where('status', '==', 'active'), limit(MAX_FUNDS)))
      .then((snap) => {
        if (cancelled) return
        const items = snap.docs.map((d) => d.data() as FundraiserDoc).sort((a, b) => a.title.localeCompare(b.title, 'uk'))
        setState({ items, loading: false, failed: false })
      })
      .catch(() => {
        if (!cancelled) setState({ items: [], loading: false, failed: true })
      })
    return () => {
      cancelled = true
    }
  }, [uid, nonce])
  return { ...state, reload: () => setNonce((n) => n + 1) }
}

interface SplitFormProps {
  /** Ручний внесок: збір, з якого відкрито форму (завжди першим і вибраним); інші - збори тих самих колекцій. */
  f?: FundraiserDoc
  /** Розподіл операції банки колекції між зборами цієї колекції. */
  bank?: { cid: string; item: CollectionBankItemDoc; fundIds: string[] }
  onBack?: () => void
  onDone: () => void
  onClose: () => void
}

interface Done {
  code: string | null
  total: number
  parts: { title: string; amount: number }[]
}

/**
 * Розподіл суми між кількома власними зборами. Ручний внесок: одна сума на частини, один чек.
 * Операція банки колекції: сума фіксована (сума операції), частини мають її вичерпати; зняття
 * розподіляється як витрати, тож без питань про те, хто вніс.
 */
export function SplitForm({ f, bank, onBack, onDone, onClose }: SplitFormProps) {
  const { user } = useAuth()
  const toast = useToast()
  const own = useOwnActiveFunds(user?.uid)
  const funds = useMemo(() => {
    if (bank) return own.items.filter((fund) => bank.fundIds.includes(fund.id))
    if (!f) return []
    const others = own.items.filter((other) => other.id !== f.id && other.inCollections.some((cid) => f.inCollections.includes(cid)))
    return [f, ...others]
  }, [own.items, f, bank])
  const fixedTotal = bank ? Math.abs(bank.item.amount) : null
  const isExpense = bank !== undefined && bank.item.amount < 0

  const [rows, setRows] = useState<Record<string, Row>>({})
  const [donor, setDonor] = useState<Donor>(f?.audience ? 'known' : 'unknown')
  const [name, setName] = useState('')
  const [method, setMethod] = useState<'cash' | 'noncash'>('cash')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<Done | null>(null)
  const [repeat, setRepeat] = useState<string[] | null>(null)

  const baseRow = (fid: string): Row => (f && fid === f.id ? { ...emptyRow, selected: true } : emptyRow)
  const rowOf = (fid: string): Row => rows[fid] ?? baseRow(fid)
  const patchRow = (fid: string, patch: Partial<Row>) => setRows((prev) => ({ ...prev, [fid]: { ...rowOf(fid), ...patch } }))

  const chosen = funds.filter((fund) => rowOf(fund.id).selected)
  const amounts = chosen.map((fund) => parseUah(rowOf(fund.id).amount))
  const total = amounts.reduce<number>((sum, value) => sum + (value ?? 0), 0)
  const remaining = fixedTotal === null ? null : fixedTotal - total

  const methods = (['cash', 'noncash'] as const).filter((m) => chosen.every((fund) => fund.methods[m]))
  const allowHidden = chosen.every((fund) => !fund.recurring)
  const effectiveDonor: Donor = isExpense ? 'unknown' : donor === 'hidden' && !allowHidden ? 'known' : donor
  const effectiveMethod = methods.includes(method) ? method : (methods[0] ?? method)
  const needsName = effectiveDonor !== 'unknown' && chosen.some((fund) => !fund.audience)
  const minParts = bank ? 1 : 2

  const rowValid = (fund: FundraiserDoc, amount: number | null) => {
    if (amount === null || amount <= 0) return false
    if (effectiveDonor === 'unknown') return true
    return fund.audience ? rowOf(fund.id).key !== null : name.trim().length > 0
  }
  const valid =
    chosen.length >= minParts &&
    (bank ? true : methods.length > 0) &&
    (remaining === null || remaining === 0) &&
    chosen.every((fund, i) => rowValid(fund, amounts[i] ?? null))

  /** Новий член товариства з'явився у складі всіх його зборів: вибираємо його в усіх вибраних зборах цього товариства. */
  const addedMember = (sid: string, key: string) => {
    own.reload()
    setRows((prev) => {
      const next = { ...prev }
      for (const fund of funds) if (fund.societyId === sid) next[fund.id] = { ...(prev[fund.id] ?? baseRow(fund.id)), key }
      return next
    })
  }

  /** Вибір людини в одному зборі підставляє ту саму людину в інших, де ще нічого не обрано. */
  const pick = (fund: FundraiserDoc, key: string | null) => {
    setRows((prev) => {
      const next = { ...prev, [fund.id]: { ...(prev[fund.id] ?? baseRow(fund.id)), key } }
      if (key === null || !fund.audience) return next
      for (const other of funds) {
        if (other.id === fund.id || !other.audience) continue
        const current = next[other.id] ?? baseRow(other.id)
        if (current.key !== null) continue
        const match = matchAudienceKey({ audience: fund.audience, key }, other.audience)
        if (match !== null) next[other.id] = { ...current, key: match }
      }
      return next
    })
  }

  /** Ділить суму операції порівну між вибраними зборами; залишок копійок - першому. */
  const splitEvenly = () => {
    if (fixedTotal === null || chosen.length === 0) return
    const share = Math.floor(fixedTotal / chosen.length)
    const extra = fixedTotal - share * chosen.length
    setRows((prev) => {
      const next = { ...prev }
      chosen.forEach((fund, i) => {
        next[fund.id] = { ...(prev[fund.id] ?? baseRow(fund.id)), amount: String((share + (i === 0 ? extra : 0)) / 100) }
      })
      return next
    })
  }

  const submit = async (confirmRepeat = false) => {
    if (!valid) return
    setBusy(true)
    try {
      const parts = chosen.map((fund, i) => ({
        fid: fund.id,
        amount: amounts[i] as number,
        ...(effectiveDonor === 'unknown' ? {} : fund.audience ? { participantKey: rowOf(fund.id).key } : { participantName: name.trim() }),
      }))
      let code: string | null = null
      if (bank) {
        const result = await api.bankAllocate({
          cid: bank.cid,
          itemId: bank.item.id,
          parts,
          donor: effectiveDonor,
          note: note.trim(),
          ...(confirmRepeat ? { confirmRepeat: true } : {}),
        })
        code = result.receiptCode ?? null
      } else {
        const result = await api.contributionAdd({
          method: effectiveMethod,
          donor: effectiveDonor,
          parts,
          note: note.trim(),
          ...(confirmRepeat ? { confirmRepeat: true } : {}),
        })
        code = result.receiptCode
      }
      for (const fund of chosen) invalidateDoc(`fundraisers/${fund.id}/views/public`, `fundraisers/${fund.id}/views/participants`)
      onDone()
      setRepeat(null)
      setDone({ code, total, parts: chosen.map((fund, i) => ({ title: fund.title, amount: amounts[i] as number })) })
    } catch (e) {
      const titles = repeatFunds(e)
      if (titles !== null) setRepeat(titles)
      else toast.error(e)
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <motion.div className="stack-lg" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
        <div className="stack center" style={{ alignItems: 'center' }}>
          <div className="avatar" style={{ width: 64, height: 64, borderRadius: 22, background: 'var(--success-soft)', color: 'var(--success)' }}>
            <Icon name="check" size={34} />
          </div>
          <h2>{formatUah(done.total)}</h2>
          <p className="muted">
            {isExpense ? 'Зняття' : 'Внесок'} розподілено між {done.parts.length} {done.parts.length === 1 ? 'збором' : 'зборами'}.
            {done.code ? ' Один чек на весь внесок.' : ''}
          </p>
        </div>
        <div className="card card-flush list">
          {done.parts.map((part, i) => (
            <div key={i} className="list-row">
              <div className="grow truncate">{part.title}</div>
              <strong className="num">{formatUah(part.amount)}</strong>
            </div>
          ))}
        </div>
        {done.code && <ReceiptBlock code={done.code} amountLabel={formatUah(done.total)} />}
        <Button block onClick={onClose}>
          Готово
        </Button>
      </motion.div>
    )
  }

  if (repeat !== null) {
    return (
      <motion.div className="stack-lg" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
        <div className="stack center" style={{ alignItems: 'center' }}>
          <div className="avatar" style={{ width: 64, height: 64, borderRadius: 22, background: 'var(--warning-soft)', color: 'var(--warning)' }}>
            <Icon name="alert" size={34} />
          </div>
          <h2>Це не перший внесок</h2>
          <p className="muted">
            У {repeat.length === 1 ? 'зборі' : 'зборах'} {repeat.map((title) => `«${title}»`).join(', ')} від цієї людини вже є внесок. Додати ще один?
          </p>
        </div>
        <div className="row">
          <Button variant="secondary" className="grow" onClick={() => setRepeat(null)}>
            Скасувати
          </Button>
          <Button className="grow" loading={busy} onClick={() => void submit(true)}>
            Так, ще один
          </Button>
        </div>
      </motion.div>
    )
  }

  return (
    <div className="stack-lg">
      {onBack && (
        <button type="button" className="row small muted" style={{ alignSelf: 'flex-start' }} onClick={onBack}>
          <Icon name="back" size={16} /> Один збір
        </button>
      )}

      {bank ? (
        <div className="stack center" style={{ alignItems: 'center', gap: 4 }}>
          <div className="label">{isExpense ? 'Зняття з банки' : 'Поповнення банки'}</div>
          <h1 className="num">{formatUah(fixedTotal ?? 0)}</h1>
          <div className="small muted truncate" style={{ maxWidth: '100%' }}>
            {[bank.item.description, bank.item.comment].filter(Boolean).join(' - ') || 'Без опису'}
          </div>
          <Chip tone={remaining === 0 ? 'success' : 'warning'}>
            {remaining === 0 ? 'Усе розподілено' : remaining !== null && remaining < 0 ? `Забагато на ${formatUah(-remaining)}` : `Лишилось розподілити ${formatUah(remaining ?? 0)}`}
          </Chip>
        </div>
      ) : (
        <div className="stack center" style={{ alignItems: 'center', gap: 4 }}>
          <div className="label">Разом</div>
          <h1 className="num">{formatUah(total)}</h1>
          <div className="small muted">Сума внеску - це сума частин по зборах</div>
        </div>
      )}

      <div className="stack">
        {funds.map((fund) => {
          const row = rowOf(fund.id)
          const isCurrent = f !== undefined && fund.id === f.id
          return (
            <div key={fund.id} className="card stack" style={{ gap: 12 }}>
              {isCurrent ? (
                <div className="row-between">
                  <strong className="truncate">{fund.title}</strong>
                  <Chip>цей збір</Chip>
                </div>
              ) : (
                <Switch checked={row.selected} onChange={(selected) => patchRow(fund.id, { selected })} label={fund.title} />
              )}
              {row.selected && (
                <>
                  <MoneyField label="Сума, ₴" value={row.amount} onChange={(amount) => patchRow(fund.id, { amount })} />
                  {effectiveDonor !== 'unknown' && fund.audience && (
                    <SelectField label={`Хто (${fund.audience.label})`} value={row.key ?? ''} onChange={(event) => pick(fund, event.target.value || null)}>
                      <option value="">Оберіть…</option>
                      {audienceItems(fund.audience).map((item) => (
                        <option key={item.key} value={item.key}>
                          {fund.audience?.kind === 'range' ? item.key : item.name}
                        </option>
                      ))}
                    </SelectField>
                  )}
                  {effectiveDonor !== 'unknown' && fund.societyId && (
                    <NewMember societyId={fund.societyId} onAdded={(member) => addedMember(fund.societyId as string, member.key)} />
                  )}
                </>
              )}
            </div>
          )
        })}
        {own.loading && <Skeleton height={64} radius={16} />}
        {!own.loading && own.failed && <p className="field-error">Не вдалося завантажити ваші збори. Спробуйте ще раз.</p>}
        {!own.loading && !own.failed && funds.length <= (f ? 1 : 0) && (
          <p className="muted small">
            {bank
              ? 'У цій колекції немає ваших активних зборів, між якими можна розподілити операцію.'
              : 'Немає інших ваших активних зборів в одній колекції з цим. Додайте їх у ту саму колекцію, щоб ділити внесок.'}
          </p>
        )}
        {bank && chosen.length > 1 && (
          <Button variant="secondary" onClick={splitEvenly}>
            Поділити порівну
          </Button>
        )}
      </div>

      {!isExpense && (
        <div className="stack">
          <Segmented
            label="Хто вніс"
            value={effectiveDonor}
            options={[
              { value: 'known' as const, label: 'Вказати' },
              { value: 'unknown' as const, label: 'Невідомо' },
              ...(allowHidden ? [{ value: 'hidden' as const, label: 'Приховати' }] : []),
            ]}
            onChange={setDonor}
          />
          <div className="field-hint">{DONOR_LABELS[effectiveDonor]}</div>
          {needsName && (
            <TextField label="Імʼя (для зборів без списку)" placeholder="Наприклад, Іван Петренко" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
          )}
        </div>
      )}

      {!bank && methods.length > 1 && (
        <Segmented
          label="Спосіб"
          value={effectiveMethod}
          options={methods.map((m) => ({ value: m, label: m === 'cash' ? 'Готівка' : 'Безготівка' }))}
          onChange={setMethod}
        />
      )}
      {!bank && chosen.length >= 2 && methods.length === 0 && <p className="field-error">У вибраних зборів немає спільного способу оплати.</p>}

      {!isExpense && (
        <TextField label="Нотатка (необовʼязково)" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} placeholder="Наприклад, «передав у конверті»" />
      )}

      <Button block loading={busy} disabled={!valid} onClick={() => void submit()}>
        {bank
          ? isExpense
            ? 'Розподілити зняття'
            : 'Розподілити поповнення'
          : chosen.length >= 2
            ? `Додати внесок на ${chosen.length} ${chosen.length < 5 ? 'збори' : 'зборів'}`
            : 'Оберіть щонайменше два збори'}
      </Button>
    </div>
  )
}

/** Назви зборів, у яких сервер просить підтвердити повторний внесок; інакше null. */
export function repeatFunds(error: unknown): string[] | null {
  const details = (error as { details?: { reason?: string; repeats?: { title?: string }[] } } | null)?.details
  if (details?.reason !== REPEAT_PAYMENT_REASON || !Array.isArray(details.repeats)) return null
  return details.repeats.map((r) => r.title ?? '')
}
