import { limit, orderBy, where } from 'firebase/firestore'
import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import { formatUah, type ExpenseDoc, type FundraiserDoc, type PaymentDoc } from '@zbyraika/shared'
import { api } from '../../api'
import { METHOD_LABELS } from '../../i18n/uk'
import { formatDateTime } from '../../lib/format'
import { invalidateDoc, useLiveList, usePagedList } from '../../lib/useDoc'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { Chip, Empty, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { AddPaymentSheet, ExpenseSheet, PaymentSheet } from './sheets'

function paymentTitle(p: PaymentDoc): string {
  if (p.participant && p.donor === 'known') return p.participant.name
  if (p.participant && p.donor === 'hidden') return `${p.participant.name} (прихований)`
  return 'Невідомо від кого'
}

function Inbox({ f, uid, onOpenPayment, onOpenExpense }: { f: FundraiserDoc; uid: string; onOpenPayment: (p: PaymentDoc) => void; onOpenExpense: (e: ExpenseDoc) => void }) {
  const toast = useToast()
  const active = f.pending > 0 ? `fundraisers/${f.id}` : null
  const payments = useLiveList<PaymentDoc>(active && `fundraisers/${f.id}/payments`, [where('ownerUid', '==', uid), where('state', '==', 'unconfirmed'), orderBy('paidAt', 'desc'), limit(50)], `${f.id}:p`)
  const expenses = useLiveList<ExpenseDoc>(active && `fundraisers/${f.id}/expenses`, [where('ownerUid', '==', uid), where('state', '==', 'unconfirmed'), orderBy('spentAt', 'desc'), limit(50)], `${f.id}:e`)
  const [busyId, setBusyId] = useState<string | null>(null)

  const refreshViews = () => invalidateDoc(`fundraisers/${f.id}/views/public`, `fundraisers/${f.id}/views/participants`)

  const run = (id: string, action: () => Promise<unknown>, message: string) => {
    setBusyId(id)
    action()
      .then(() => {
        refreshViews()
        toast.show(message, 'success')
      })
      .catch(toast.error)
      .finally(() => setBusyId(null))
  }

  if (f.pending === 0) return null
  const total = payments.items.length + expenses.items.length

  return (
    <section className="stack" aria-labelledby="inbox-title">
      <div className="row-between">
        <h2 id="inbox-title">Нерозібране</h2>
        <Chip tone="warning">{f.pending}</Chip>
      </div>
      <p className="muted small">Ці операції зʼявились у банці й уже враховані в підсумках. Підтвердіть їх або відхиліть, якщо вони не стосуються збору.</p>
      {payments.loading && expenses.loading && <Skeleton height={96} radius={20} />}
      <AnimatePresence initial={false}>
        {payments.items.map((p) => (
          <motion.div key={p.id} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: -40 }} className="card stack" style={{ gap: 10 }}>
            <button type="button" className="row-between" onClick={() => onOpenPayment(p)} style={{ textAlign: 'left', width: '100%' }}>
              <div className="row" style={{ minWidth: 0 }}>
                <div className="avatar" style={{ background: 'var(--success-soft)', color: 'var(--success)' }}>
                  <Icon name="jar" />
                </div>
                <div className="grow" style={{ minWidth: 0 }}>
                  <strong className="num" style={{ fontSize: 18 }}>+{formatUah(p.amount)}</strong>
                  <div className="small muted truncate">{p.note || 'Поповнення банки'}</div>
                </div>
              </div>
              <span className="small faint">{formatDateTime(p.paidAt)}</span>
            </button>
            <div className="row">
              <Button size="sm" className="grow" loading={busyId === p.id} onClick={() => run(p.id, () => api.paymentUpdate({ fid: f.id, pid: p.id, patch: { confirm: true } }), 'Підтверджено')}>
                <Icon name="check" size={18} /> Підтвердити
              </Button>
              <Button size="sm" variant="secondary" className="grow" onClick={() => onOpenPayment(p)}>
                Хто вніс?
              </Button>
              <ConfirmButton size="sm" label={<Icon name="trash" size={18} />} confirmLabel="Точно?" aria-label="Відхилити" onConfirm={() => run(p.id, () => api.paymentReject({ fid: f.id, pid: p.id }), 'Відхилено й прибрано із зібраного')} />
            </div>
          </motion.div>
        ))}
        {expenses.items.map((e) => (
          <motion.div key={e.id} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: -40 }} className="card stack" style={{ gap: 10 }}>
            <button type="button" className="row-between" onClick={() => onOpenExpense(e)} style={{ textAlign: 'left', width: '100%' }}>
              <div className="row" style={{ minWidth: 0 }}>
                <div className="avatar" style={{ background: 'var(--warning-soft)', color: 'var(--warning)' }}>
                  <Icon name="receipt" />
                </div>
                <div className="grow" style={{ minWidth: 0 }}>
                  <strong className="num" style={{ fontSize: 18 }}>-{formatUah(e.amount)}</strong>
                  <div className="small muted truncate">{e.title}</div>
                </div>
              </div>
              <span className="small faint">{formatDateTime(e.spentAt)}</span>
            </button>
            <div className="row">
              <Button size="sm" className="grow" loading={busyId === e.id} onClick={() => run(e.id, () => api.expenseUpdate({ fid: f.id, eid: e.id, patch: { confirm: true } }), 'Підтверджено')}>
                <Icon name="check" size={18} /> Підтвердити
              </Button>
              <Button size="sm" variant="secondary" className="grow" onClick={() => onOpenExpense(e)}>
                Додати опис
              </Button>
              <ConfirmButton size="sm" label={<Icon name="trash" size={18} />} confirmLabel="Точно?" aria-label="Відхилити" onConfirm={() => run(e.id, () => api.expenseReject({ fid: f.id, eid: e.id }), 'Відхилено й прибрано з витрат')} />
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
      {total === 0 && !payments.loading && !expenses.loading && <p className="muted small">Усе розібрано.</p>}
    </section>
  )
}

export function PaymentsTab({ f, uid }: { f: FundraiserDoc; uid: string }) {
  const list = usePagedList<PaymentDoc>(`fundraisers/${f.id}/payments`, [where('ownerUid', '==', uid), orderBy('paidAt', 'desc')], `${f.id}:${f.totals.paymentsCount}:${f.pending}`)
  const [selected, setSelected] = useState<PaymentDoc | null>(null)
  const [selectedExpense, setSelectedExpense] = useState<ExpenseDoc | null>(null)
  const [adding, setAdding] = useState(false)

  const visible = list.items.filter((p) => p.state !== 'unconfirmed')

  return (
    <div className="stack-lg">
      <Inbox f={f} uid={uid} onOpenPayment={setSelected} onOpenExpense={setSelectedExpense} />

      <section className="stack" aria-labelledby="payments-title">
        <div className="row-between">
          <h2 id="payments-title">Усі внески</h2>
          <Button size="sm" onClick={() => setAdding(true)} disabled={f.status === 'completed'}>
            <Icon name="plus" size={18} /> Додати
          </Button>
        </div>
        {list.loading ? (
          <>
            <Skeleton height={64} radius={16} />
            <Skeleton height={64} radius={16} />
          </>
        ) : visible.length === 0 ? (
          <div className="card">
            <Empty icon="wallet" title="Внесків ще немає" text="Додайте перший внесок вручну або підключіть банку monobank в налаштуваннях." />
          </div>
        ) : (
          <div className="card card-flush list">
            {visible.map((p) => (
              <button key={p.id} type="button" className="list-row" onClick={() => setSelected(p)} style={{ opacity: p.state === 'rejected' ? 0.55 : 1 }}>
                <div className="avatar">
                  <Icon name={p.method === 'cash' ? 'cash' : p.method === 'jar' ? 'jar' : p.method === 'offset' ? 'coin' : 'card'} />
                </div>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="truncate" style={{ fontWeight: 650 }}>{paymentTitle(p)}</div>
                  <div className="small muted">
                    {formatDateTime(p.paidAt)} · {METHOD_LABELS[p.method]}
                    {p.contributionId && ' · частина внеску'}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <strong className="num" style={{ textDecoration: p.state === 'rejected' ? 'line-through' : undefined }}>{formatUah(p.amount)}</strong>
                  {p.state === 'rejected' && <div className="small" style={{ color: 'var(--danger)' }}>відхилено</div>}
                </div>
              </button>
            ))}
          </div>
        )}
        {list.hasMore && (
          <Button variant="secondary" loading={list.loadingMore} onClick={list.loadMore}>
            Показати ще
          </Button>
        )}
      </section>

      <PaymentSheet payment={selected} f={f} onClose={() => setSelected(null)} onChanged={list.reload} />
      <ExpenseSheet expense={selectedExpense} f={f} onClose={() => setSelectedExpense(null)} onChanged={list.reload} />
      <AddPaymentSheet open={adding} onClose={() => setAdding(false)} f={f} onDone={list.reload} />
    </div>
  )
}
