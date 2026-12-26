import { motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { SOCIETY_QR_MINUTES, formatUah, parseUah, type FundraiserView, type SocietyDoc, type SocietySlot } from '@zbyraika/shared'
import { api } from '../../api'
import { formatDate, initials } from '../../lib/format'
import { useDoc, useLiveDoc } from '../../lib/useDoc'
import { useNow } from '../../lib/useNow'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { Banner, Chip } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { MoneyField, Segmented, SelectField } from '../../ui/Inputs'
import { listItem } from '../../ui/Layout'
import { AnimatedMoney } from '../../ui/Numbers'
import { QrCode } from '../../ui/QrCode'
import { Sheet } from '../../ui/Sheet'
import { PurchaseSheet } from '../societies/PurchaseSheet'
import { payUrl } from '../societies/Settle'

interface FundRef {
  id: string
  title: string
}

/**
 * Передача грошей у межах спільного збору: обовʼязково вказується, кому саме (або від кого). Гроші рухаються поза
 * застосунком, тут лише фіксація. Можна й наперед: баланс сам порахує, що тепер винні вам. Внесок понад борг отримувач
 * підтверджує завжди явно.
 */
function TransferSheet({ open, onClose, society, mine, fund }: { open: boolean; onClose: () => void; society: SocietyDoc; mine: SocietySlot; fund: FundRef }) {
  const toast = useToast()
  const now = useNow(15_000)
  const others = society.slots.filter((slot) => slot.status !== 'left' && slot.key !== mine.key)
  const [way, setWay] = useState<'gave' | 'got'>('gave')
  const [otherKey, setOtherKey] = useState('')
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState<'qr' | 'paid' | 'received' | null>(null)
  const [qr, setQr] = useState<{ token: string; expiresAt: number } | null>(null)

  useEffect(() => {
    if (!open) return
    setWay('gave')
    setOtherKey(others[0]?.key ?? '')
    setAmount('')
    setQr(null)
    setBusy(null)
    // Склад не перераховуємо, поки вікно відкрите.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const kop = parseUah(amount)
  const other = others.find((slot) => slot.key === otherKey)
  const valid = kop !== null && kop > 0 && Boolean(other)

  const finish = (message: string) => {
    toast.show(message, 'success')
    setBusy(null)
    onClose()
  }
  const run = (kind: 'qr' | 'paid' | 'received') => {
    if (kop === null || !other) return
    setBusy(kind)
    const failed = (e: unknown) => {
      toast.error(e)
      setBusy(null)
    }
    if (kind === 'qr') {
      api
        .settleQr({ sid: society.id, to: other.key, amount: kop, fid: fund.id })
        .then((result) => {
          setQr({ token: result.token, expiresAt: result.expiresAt })
          setBusy(null)
        })
        .catch(failed)
    } else if (kind === 'paid') {
      api
        .settlePaid({ sid: society.id, to: other.key, amount: kop, fid: fund.id })
        .then((result) => finish(result.applied ? 'Передачу враховано' : `Запит надіслано: ${other.nick} підтвердить, коли отримає`))
        .catch(failed)
    } else {
      api
        .settleReceived({ sid: society.id, from: other.key, amount: kop, fid: fund.id })
        .then(() => finish('Враховано: ви отримали гроші'))
        .catch(failed)
    }
  }

  const minutes = qr ? Math.min(SOCIETY_QR_MINUTES, Math.max(1, Math.ceil((qr.expiresAt - now) / 60_000))) : 0

  return (
    <Sheet open={open} onClose={onClose} title="Передати гроші">
      <div className="stack-lg">
        {qr && other ? (
          <div className="stack-lg" style={{ alignItems: 'center', textAlign: 'center' }}>
            <p className="muted">
              Покажіть цей QR людині, якій передаєте гроші ({other.nick}): вона побачить «Ви отримуєте {formatUah(kop ?? 0)}» і, порахувавши, підтвердить.
            </p>
            <QrCode text={payUrl(window.location.origin, qr.token)} label={`QR передачі ${formatUah(kop ?? 0)} для ${other.nick}`} />
            <p className="small muted">Одноразовий, діє ще близько {minutes} хв. Гроші передаються поза застосунком.</p>
            <Button block variant="secondary" onClick={onClose}>
              Готово
            </Button>
          </div>
        ) : (
          <>
            <p className="muted small">
              Збір «{fund.title}»: гроші переходять між людьми, окремого рахунку немає. Вкажіть, кому саме ви передали (або від кого отримали): це враховується в позиціях і в загальному балансі. Можна й наперед.
            </p>
            <Segmented
              label="Що сталося"
              value={way}
              options={[
                { value: 'gave', label: 'Я передав(ла)' },
                { value: 'got', label: 'Я отримав(ла)' },
              ]}
              onChange={setWay}
            />
            <SelectField label={way === 'gave' ? 'Кому' : 'Від кого'} value={otherKey} onChange={(event) => setOtherKey(event.target.value)}>
              {others.map((slot) => (
                <option key={slot.key} value={slot.key}>
                  {slot.nick}
                  {slot.status === 'named' ? ' · ще без акаунта' : ''}
                </option>
              ))}
            </SelectField>
            <MoneyField label="Сума, ₴" value={amount} onChange={setAmount} autoFocus />
            {way === 'got' ? (
              <Button block loading={busy === 'received'} disabled={!valid} onClick={() => run('received')}>
                <Icon name="check" size={18} /> Записати отримання
              </Button>
            ) : (
              <>
                <Button block loading={busy === 'qr'} disabled={!valid} onClick={() => run('qr')}>
                  <Icon name="qr" size={18} /> Показати QR
                </Button>
                <Button block variant="secondary" loading={busy === 'paid'} disabled={!valid} onClick={() => run('paid')}>
                  Записати передачу
                </Button>
                <p className="field-hint">Записана передача чекає підтвердження отримувача (якщо він не вимкнув його). З QR підтвердження займає мить. Понад борг отримувач підтверджує завжди.</p>
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  )
}

/** Підсумок позиції: скільки групі винні цій людині чи скільки вона має передати. */
function Balance({ value }: { value: number }) {
  if (value === 0) return <Chip tone="success">розрахувався</Chip>
  return value > 0 ? <strong className="num" style={{ color: 'var(--success)' }}>+{formatUah(value)}</strong> : <strong className="num" style={{ color: 'var(--danger)' }}>−{formatUah(-value)}</strong>
}

/**
 * Спільний збір товариства (розділ 21), сторінка для учасників: що ще треба передати, позиції кожного, витрати з платником
 * і кнопки «Додати витрату» та «Передати гроші». Борги між парами лишаються у вкладці «Баланс» товариства.
 */
export function SharedFund({ view: initial, fid }: { view: FundraiserView; fid: string }) {
  const { user } = useAuth()
  const toast = useToast()
  // Позиції оновлюються наживо: інші учасники теж додають витрати й передають гроші.
  const live = useLiveDoc<FundraiserView>(user ? `fundraisers/${fid}/views/participants` : null)
  const view = live.data ?? initial
  const shared = view.shared
  const society = useDoc<SocietyDoc>(user && shared ? `societies/${shared.sid}` : null, 60_000)
  const [expenseOpen, setExpenseOpen] = useState(false)
  const [transferOpen, setTransferOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  if (!shared) return null

  const mine = society.data?.slots.find((slot) => slot.status === 'member' && slot.uid === user?.uid) ?? null
  const spent = shared.rows.reduce((sum, row) => sum + row.spent, 0)
  const closed = view.status !== 'active'
  const fund: FundRef = { id: fid, title: view.title }

  const cancel = (pid: string) => {
    if (!mine) return
    setBusyId(pid)
    api
      .purchaseCancel({ sid: shared.sid, pid })
      .then(() => toast.show('Витрату скасовано, позиції перераховано'))
      .catch(toast.error)
      .finally(() => setBusyId(null))
  }

  return (
    <>
      <motion.section className="hero" aria-label="Підсумок спільного збору" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}>
        <div className="row-between" style={{ marginBottom: 6 }}>
          <span className="hero-label">{shared.need > 0 ? 'Ще треба передати' : shared.expenses > 0 ? 'Усі розрахувались' : 'Спільний збір товариства'}</span>
          {view.status === 'completed' && <span className="hero-chip">Завершено</span>}
        </div>
        <div className="hero-num">
          <AnimatedMoney value={shared.need} />
        </div>
        <div className="hero-sub">
          Витрачено {formatUah(spent)} · витрат: {shared.expenses} · передач грошей: {shared.transfers}
        </div>
      </motion.section>

      {closed && <Banner tone="info">Збір завершено: нові витрати й передачі грошей не приймаються. Відновіть його у керуванні, щоб продовжити.</Banner>}

      <motion.section className="stack" variants={listItem} aria-label="Дії">
        {mine ? (
          <div className="row">
            <Button className="grow" onClick={() => setExpenseOpen(true)} disabled={closed}>
              <Icon name="receipt" size={20} /> Додати витрату
            </Button>
            <Button className="grow" variant="secondary" onClick={() => setTransferOpen(true)} disabled={closed}>
              <Icon name="cash" size={20} /> Передати гроші
            </Button>
          </div>
        ) : (
          <p className="muted small">Додавати витрати й передавати гроші можуть учасники товариства.</p>
        )}
        <p className="field-hint">
          Збір на товаристві, а не на людині: кожен записує, що витратив (за замовчуванням свою витрату, але можна й за когось), а внески враховуються з тим, кому саме їх передано. Окремого рахунку немає, усе об'єднується з балансом товариства.
        </p>
        <Link to={`/${shared.sid}?tab=balance`} className="small" style={{ fontWeight: 700 }}>
          Борги й розрахунки в товаристві
        </Link>
      </motion.section>

      <motion.section className="stack" variants={listItem} aria-labelledby="shared-rows">
        <h2 id="shared-rows">Хто скільки</h2>
        <div className="card card-flush list">
          {shared.rows.map((row) => (
            <div key={row.key} className="list-row" style={{ gap: 10 }}>
              <div className="avatar">{initials(row.name)}</div>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="truncate" style={{ fontWeight: 650 }}>
                  {row.name}
                  {mine?.key === row.key ? ' (ви)' : ''}
                </div>
                <div className="small muted">
                  витратив(ла) {formatUah(row.spent)} · частка {formatUah(row.share)}
                </div>
              </div>
              <Balance value={row.balance} />
            </div>
          ))}
        </div>
        <p className="field-hint">«+» - групі винні цій людині, «−» - вона ще має передати (з урахуванням уже переданого).</p>
      </motion.section>

      {view.expenses !== null && (
        <motion.section className="stack" variants={listItem} aria-labelledby="shared-expenses">
          <h2 id="shared-expenses">Витрати</h2>
          {view.expenses.length === 0 ? (
            <p className="muted small">Витрат поки немає.</p>
          ) : (
            <div className="card card-flush list">
              {view.expenses.map((entry) => (
                <div key={entry.id} className="list-row" style={{ gap: 10 }}>
                  <div className="avatar">
                    <Icon name="receipt" />
                  </div>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 650, overflowWrap: 'anywhere' }}>{entry.title}</div>
                    <div className="small muted">
                      {entry.by ?? '?'} заплатив(ла) · {formatDate(entry.at)}
                    </div>
                  </div>
                  <strong className="num">{formatUah(entry.amount)}</strong>
                  {mine && entry.payerKey === mine.key && !closed && (
                    <ConfirmButton size="sm" label={<Icon name="trash" size={16} />} confirmLabel="Скасувати?" aria-label={`Скасувати витрату «${entry.title}»`} loading={busyId === entry.id} onConfirm={() => cancel(entry.id)} />
                  )}
                </div>
              ))}
            </div>
          )}
        </motion.section>
      )}

      {society.data && mine && (
        <>
          <PurchaseSheet open={expenseOpen} onClose={() => setExpenseOpen(false)} society={society.data} mine={mine} fund={fund} />
          <TransferSheet open={transferOpen} onClose={() => setTransferOpen(false)} society={society.data} mine={mine} fund={fund} />
        </>
      )}
    </>
  )
}
