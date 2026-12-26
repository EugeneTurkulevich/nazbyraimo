import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { REPEAT_PAYMENT_REASON, formatUah, parseUah, type ContributionDoc, type ExpenseDoc, type FundraiserDoc, type PaymentDoc } from '@zbyraika/shared'
import { api } from '../../api'
import { METHOD_LABELS } from '../../i18n/uk'
import { formatDateTime } from '../../lib/format'
import { invalidateDoc, useDoc } from '../../lib/useDoc'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { DonorPicker, donorValid, emptyDonor, type DonorValue } from '../../ui/DonorPicker'
import { Chip } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { MoneyField, Segmented, TextArea, TextField } from '../../ui/Inputs'
import { ReceiptBlock } from '../../ui/ReceiptBlock'
import { Sheet } from '../../ui/Sheet'
import { SplitForm } from './SplitForm'

const donorPayload = (value: DonorValue, hasAudience: boolean) => ({
  donor: value.donor,
  participantKey: value.donor !== 'unknown' && hasAudience ? value.participantKey : null,
  participantName: value.donor !== 'unknown' && !hasAudience ? value.participantName.trim() : null,
})

interface RepeatInfo {
  name: string
  /** Повтор за період (періодичний збір) чи за весь збір. */
  scope: 'period' | 'collection'
}

/** Сервер просить підтвердити внесок від учасника, який уже вносив: повертає, хто саме і за що, інакше null. */
function repeatPaymentInfo(error: unknown): RepeatInfo | null {
  const details = (error as { details?: { reason?: string; participantName?: string; scope?: string } } | null)?.details
  if (details?.reason !== REPEAT_PAYMENT_REASON) return null
  return { name: details.participantName ?? '', scope: details.scope === 'period' ? 'period' : 'collection' }
}

function RepeatNotice({ info, busy, onConfirm, onCancel }: { info: RepeatInfo; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <motion.div className="stack-lg" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
      <div className="stack center" style={{ alignItems: 'center' }}>
        <div className="avatar" style={{ width: 64, height: 64, borderRadius: 22, background: 'var(--warning-soft)', color: 'var(--warning)' }}>
          <Icon name="alert" size={34} />
        </div>
        <h2>Це не перший внесок</h2>
        <p className="muted">
          Від {info.name ? `«${info.name}»` : 'цього учасника'} {info.scope === 'period' ? 'за цей період' : 'у цьому зборі'} вже є внесок. Додати ще один?
        </p>
      </div>
      <div className="row">
        <Button variant="secondary" className="grow" onClick={onCancel}>
          Скасувати
        </Button>
        <Button className="grow" loading={busy} onClick={onConfirm}>
          Так, ще один
        </Button>
      </div>
    </motion.div>
  )
}

function parseLinks(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

// ---------- Додати внесок ----------

interface AddPaymentSheetProps {
  open: boolean
  onClose: () => void
  f: FundraiserDoc
  onDone: () => void
  /** Заздалегідь заповнити учасника й суму (дотик по клітинці таблиці внесків). */
  prefill?: { participantKey: string; amount: number } | null
}

export function AddPaymentSheet({ open, onClose, f, onDone, prefill = null }: AddPaymentSheetProps) {
  const toast = useToast()
  const methods = [
    ...(f.methods.cash ? [{ value: 'cash' as const, label: 'Готівка' }] : []),
    ...(f.methods.noncash ? [{ value: 'noncash' as const, label: 'Безготівка' }] : []),
  ]
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<'cash' | 'noncash'>(methods[0]?.value ?? 'cash')
  const initialDonor: DonorValue = { ...emptyDonor, donor: f.audience ? 'known' : 'unknown' }
  const [donor, setDonor] = useState<DonorValue>(initialDonor)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ code: string; amount: number } | null>(null)
  const [repeat, setRepeat] = useState<RepeatInfo | null>(null)
  const [split, setSplit] = useState(false)
  const canSplit = f.inCollections.length > 0 && !prefill

  useEffect(() => {
    if (open) {
      setSplit(false)
      setAmount(prefill ? String(prefill.amount / 100) : '')
      setDonor(prefill ? { ...emptyDonor, donor: 'known', participantKey: prefill.participantKey } : f.audience ? { ...emptyDonor, donor: 'known' } : emptyDonor)
      setNote('')
      setDone(null)
      setRepeat(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const kopiykas = parseUah(amount)
  const valid = kopiykas !== null && kopiykas > 0 && donorValid(donor, f.audience) && methods.length > 0

  const submit = async (confirmRepeat = false) => {
    if (!valid || kopiykas === null) return
    setBusy(true)
    try {
      const result = await api.paymentAdd({
        fid: f.id,
        amount: kopiykas,
        method,
        note: note.trim(),
        ...donorPayload(donor, f.audience !== null),
        ...(confirmRepeat ? { confirmRepeat: true } : {}),
      })
      invalidateDoc(`fundraisers/${f.id}/views/public`, `fundraisers/${f.id}/views/participants`)
      onDone()
      setRepeat(null)
      setDone({ code: result.receiptCode, amount: kopiykas })
    } catch (e) {
      const info = repeatPaymentInfo(e)
      if (info !== null) setRepeat(info)
      else toast.error(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title={split ? 'Внесок на кілька зборів' : done ? 'Внесок додано' : repeat !== null ? 'Ще один внесок?' : 'Додати внесок'}>
      {split ? (
        <SplitForm f={f} onBack={() => setSplit(false)} onDone={onDone} onClose={onClose} />
      ) : done ? (
        <motion.div className="stack-lg" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
          <div className="stack center" style={{ alignItems: 'center' }}>
            <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 380, damping: 14 }} className="avatar" style={{ width: 64, height: 64, borderRadius: 22, background: 'var(--success-soft)', color: 'var(--success)' }}>
              <Icon name="check" size={34} />
            </motion.div>
            <h2>{formatUah(done.amount)}</h2>
            <p className="muted">Внесок зараховано до збору. Передайте чек тому, хто вніс гроші.</p>
          </div>
          <ReceiptBlock code={done.code} amountLabel={formatUah(done.amount)} />
          <div className="row">
            <Button variant="secondary" className="grow" onClick={onClose}>
              Готово
            </Button>
            <Button
              className="grow"
              onClick={() => {
                setDone(null)
                setAmount('')
                setDonor(initialDonor)
                setNote('')
              }}
            >
              Додати ще
            </Button>
          </div>
        </motion.div>
      ) : repeat !== null ? (
        <RepeatNotice info={repeat} busy={busy} onConfirm={() => void submit(true)} onCancel={() => setRepeat(null)} />
      ) : (
        <div className="stack-lg">
          <MoneyField big autoFocus label="Сума, ₴" value={amount} onChange={setAmount} />
          {methods.length > 1 && <Segmented label="Спосіб" value={method} options={methods} onChange={setMethod} />}
          {methods.length === 0 && <p className="field-error">Вимкнено і готівку, і безготівку. Увімкніть спосіб у налаштуваннях збору.</p>}
          <DonorPicker audience={f.audience} societyId={f.societyId} value={donor} onChange={setDonor} allowHidden={!f.recurring} />
          <TextField label="Нотатка (необовʼязково)" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} placeholder="Наприклад, «передав у конверті»" />
          <Button block loading={busy} disabled={!valid} onClick={() => void submit()}>
            Додати внесок
          </Button>
          {canSplit && (
            <Button block variant="secondary" onClick={() => setSplit(true)}>
              <Icon name="users" size={18} /> Розділити між зборами
            </Button>
          )}
        </div>
      )}
    </Sheet>
  )
}

// ---------- Платіж: деталі, підтвердження, відхилення ----------

interface PaymentSheetProps {
  payment: PaymentDoc | null
  f: FundraiserDoc
  onClose: () => void
  onChanged: () => void
}

export function PaymentSheet({ payment, f, onClose, onChanged }: PaymentSheetProps) {
  const toast = useToast()
  const [donor, setDonor] = useState<DonorValue>(emptyDonor)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<'save' | 'confirm' | 'reject' | null>(null)
  const [repeat, setRepeat] = useState<(RepeatInfo & { confirm: boolean }) | null>(null)
  // Частина внеску на кілька зборів: обгортка потрібна, щоб показати розподіл і скасувати внесок цілком.
  const contribution = useDoc<ContributionDoc>(payment?.contributionId ? `contributions/${payment.contributionId}` : null, 30_000)

  useEffect(() => {
    setRepeat(null)
    if (!payment) return
    setDonor({
      donor: payment.donor === 'unknown' && payment.state === 'unconfirmed' ? 'known' : payment.donor,
      participantKey: f.audience ? (payment.participant?.key ?? null) : null,
      participantName: !f.audience ? (payment.participant?.name ?? '') : '',
    })
    setNote(payment.note)
  }, [payment, f.audience])

  if (!payment) return <Sheet open={false} onClose={onClose} title="Платіж">{null}</Sheet>

  const rejected = payment.state === 'rejected'
  const unconfirmed = payment.state === 'unconfirmed'

  const save = async (confirm: boolean, confirmRepeat = false) => {
    setBusy(confirm ? 'confirm' : 'save')
    try {
      await api.paymentUpdate({
        fid: f.id,
        pid: payment.id,
        patch: { ...donorPayload(donor, f.audience !== null), note: note.trim(), ...(confirm ? { confirm: true } : {}) },
        ...(confirmRepeat ? { confirmRepeat: true } : {}),
      })
      invalidateDoc(`fundraisers/${f.id}/views/public`, `fundraisers/${f.id}/views/participants`)
      toast.show(confirm ? 'Платіж підтверджено' : 'Збережено', 'success')
      setRepeat(null)
      onChanged()
      onClose()
    } catch (e) {
      const info = repeatPaymentInfo(e)
      if (info !== null) setRepeat({ ...info, confirm })
      else toast.error(e)
    } finally {
      setBusy(null)
    }
  }

  const reject = async () => {
    setBusy('reject')
    try {
      if (payment.contributionId) {
        await api.contributionReject({ id: payment.contributionId })
        const parts = contribution.data?.parts ?? [{ fid: f.id }]
        for (const part of parts) invalidateDoc(`fundraisers/${part.fid}/views/public`, `fundraisers/${part.fid}/views/participants`)
        invalidateDoc(`contributions/${payment.contributionId}`)
        toast.show('Внесок скасовано в усіх зборах')
      } else {
        await api.paymentReject({ fid: f.id, pid: payment.id })
        invalidateDoc(`fundraisers/${f.id}/views/public`, `fundraisers/${f.id}/views/participants`)
        toast.show('Платіж відхилено й прибрано із зібраного')
      }
      onChanged()
      onClose()
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(null)
    }
  }

  return (
    <Sheet open={payment !== null} onClose={onClose} title={repeat ? 'Ще один внесок?' : 'Платіж'}>
      {repeat ? (
        <RepeatNotice info={repeat} busy={busy !== null} onConfirm={() => void save(repeat.confirm, true)} onCancel={() => setRepeat(null)} />
      ) : (
      <div className="stack-lg">
        <div className="stack" style={{ alignItems: 'center', textAlign: 'center', gap: 6 }}>
          <h1 className="num">{formatUah(payment.amount)}</h1>
          <div className="row" style={{ flexWrap: 'wrap', justifyContent: 'center', gap: 6 }}>
            <Chip>{METHOD_LABELS[payment.method]}</Chip>
            {unconfirmed && <Chip tone="warning">Нерозібране</Chip>}
            {rejected && <Chip tone="danger">Відхилено</Chip>}
            <span className="small muted">{formatDateTime(payment.paidAt)}</span>
          </div>
          {payment.note && <p className="muted small">{payment.note}</p>}
        </div>

        {!rejected && (
          <>
            <DonorPicker audience={f.audience} societyId={f.societyId} value={donor} onChange={setDonor} allowHidden={!f.recurring || payment.donor === 'hidden'} />
            <TextField label="Нотатка" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
          </>
        )}

        {payment.contributionId && contribution.data && (
          <div className="card stack" style={{ gap: 8 }}>
            <div className="row-between">
              <strong>Частина внеску {formatUah(contribution.data.amount)}</strong>
              <Chip>{contribution.data.parts.length} збори</Chip>
            </div>
            <div className="list">
              {contribution.data.parts.map((part) => (
                <div key={part.pid} className="row-between small" style={{ padding: '4px 0' }}>
                  <span className={part.fid === f.id ? '' : 'muted'} style={{ fontWeight: part.fid === f.id ? 650 : 400 }}>
                    {part.title}
                  </span>
                  <span className="num">{formatUah(part.amount)}</span>
                </div>
              ))}
            </div>
            <p className="field-hint">Внесок скасовується цілком, в усіх зборах одразу. Суму й розподіл змінити не можна: скасуйте внесок і додайте новий.</p>
          </div>
        )}

        {payment.receiptCode && !rejected && (
          <ReceiptBlock code={payment.receiptCode} amountLabel={formatUah(contribution.data?.amount ?? payment.amount)} />
        )}

        {!rejected && (
          <div className="stack">
            {unconfirmed ? (
              <Button block loading={busy === 'confirm'} disabled={!donorValid(donor, f.audience)} onClick={() => void save(true)}>
                <Icon name="check" size={20} /> Підтвердити
              </Button>
            ) : (
              <Button block loading={busy === 'save'} disabled={!donorValid(donor, f.audience)} onClick={() => void save(false)}>
                Зберегти
              </Button>
            )}
            <ConfirmButton
              block
              label={payment.contributionId ? 'Скасувати внесок цілком' : unconfirmed ? 'Відхилити (не наш внесок)' : 'Відхилити платіж'}
              loading={busy === 'reject'}
              onConfirm={() => void reject()}
            />
          </div>
        )}
      </div>
      )}
    </Sheet>
  )
}

// ---------- Витрати ----------

export function AddExpenseSheet({ open, onClose, f, onDone }: { open: boolean; onClose: () => void; f: FundraiserDoc; onDone: () => void }) {
  const toast = useToast()
  const [title, setTitle] = useState('')
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')
  const [links, setLinks] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) {
      setTitle('')
      setAmount('')
      setDescription('')
      setLinks('')
    }
  }, [open])

  const kopiykas = parseUah(amount)
  const valid = title.trim().length > 0 && kopiykas !== null && kopiykas > 0

  return (
    <Sheet open={open} onClose={onClose} title="Додати витрату">
      <div className="stack-lg">
        <TextField label="На що витрачено" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} placeholder="Наприклад, «Цемент»" autoFocus />
        <MoneyField label="Сума, ₴" value={amount} onChange={setAmount} />
        <TextArea label="Опис (необовʼязково)" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} />
        <TextArea label="Посилання (чек, фото, накладна)" hint="Кожне посилання з нового рядка, лише https://. Файли ми не зберігаємо." value={links} onChange={(event) => setLinks(event.target.value)} placeholder="https://" />
        <Button
          block
          loading={busy}
          disabled={!valid}
          onClick={() => {
            if (kopiykas === null) return
            setBusy(true)
            api
              .expenseAdd({ fid: f.id, title: title.trim(), amount: kopiykas, description: description.trim(), links: parseLinks(links) })
              .then(() => {
                invalidateDoc(`fundraisers/${f.id}/views/public`, `fundraisers/${f.id}/views/participants`)
                toast.show('Витрату додано', 'success')
                onDone()
                onClose()
              })
              .catch(toast.error)
              .finally(() => setBusy(false))
          }}
        >
          Додати витрату
        </Button>
      </div>
    </Sheet>
  )
}

export function ExpenseSheet({ expense, f, onClose, onChanged }: { expense: ExpenseDoc | null; f: FundraiserDoc; onClose: () => void; onChanged: () => void }) {
  const toast = useToast()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [links, setLinks] = useState('')
  const [busy, setBusy] = useState<'save' | 'confirm' | 'reject' | null>(null)

  useEffect(() => {
    if (!expense) return
    setTitle(expense.title)
    setDescription(expense.description)
    setLinks(expense.links.join('\n'))
  }, [expense])

  if (!expense) return <Sheet open={false} onClose={onClose} title="Витрата">{null}</Sheet>
  const rejected = expense.state === 'rejected'
  const unconfirmed = expense.state === 'unconfirmed'

  const done = (message: string) => {
    invalidateDoc(`fundraisers/${f.id}/views/public`, `fundraisers/${f.id}/views/participants`)
    toast.show(message, 'success')
    onChanged()
    onClose()
  }

  const save = (confirm: boolean) => {
    setBusy(confirm ? 'confirm' : 'save')
    api
      .expenseUpdate({ fid: f.id, eid: expense.id, patch: { title: title.trim(), description: description.trim(), links: parseLinks(links), ...(confirm ? { confirm: true } : {}) } })
      .then(() => done(confirm ? 'Витрату підтверджено' : 'Збережено'))
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  return (
    <Sheet open={expense !== null} onClose={onClose} title="Витрата">
      <div className="stack-lg">
        <div className="stack" style={{ alignItems: 'center', textAlign: 'center', gap: 6 }}>
          <h1 className="num">{formatUah(expense.amount)}</h1>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
            {unconfirmed && <Chip tone="warning">Нерозібране</Chip>}
            {rejected && <Chip tone="danger">Відхилено</Chip>}
            <span className="small muted">{formatDateTime(expense.spentAt)}</span>
          </div>
        </div>
        {!rejected && (
          <>
            <TextField label="Назва" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} />
            <TextArea label="Опис" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} />
            <TextArea label="Посилання" hint="Кожне з нового рядка, лише https://" value={links} onChange={(event) => setLinks(event.target.value)} />
            <div className="stack">
              {unconfirmed ? (
                <Button block loading={busy === 'confirm'} disabled={!title.trim()} onClick={() => save(true)}>
                  <Icon name="check" size={20} /> Підтвердити
                </Button>
              ) : (
                <Button block loading={busy === 'save'} disabled={!title.trim()} onClick={() => save(false)}>
                  Зберегти
                </Button>
              )}
              <ConfirmButton
                block
                label="Відхилити витрату"
                loading={busy === 'reject'}
                onConfirm={() => {
                  setBusy('reject')
                  api
                    .expenseReject({ fid: f.id, eid: expense.id })
                    .then(() => done('Витрату відхилено й прибрано з підсумків'))
                    .catch(toast.error)
                    .finally(() => setBusy(null))
                }}
              />
            </div>
          </>
        )}
      </div>
    </Sheet>
  )
}
