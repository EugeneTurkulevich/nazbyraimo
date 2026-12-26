import { orderBy, where } from 'firebase/firestore'
import { useState } from 'react'
import { formatUah, type ExpenseDoc, type FundraiserDoc } from '@zbyraika/shared'
import { formatDate } from '../../lib/format'
import { usePagedList } from '../../lib/useDoc'
import { Button } from '../../ui/Button'
import { Chip, Empty, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { AddExpenseSheet, ExpenseSheet } from './sheets'

export function ExpensesTab({ f, uid }: { f: FundraiserDoc; uid: string }) {
  const list = usePagedList<ExpenseDoc>(`fundraisers/${f.id}/expenses`, [where('ownerUid', '==', uid), orderBy('spentAt', 'desc')], `${f.id}:${f.totals.expensesCount}:${f.pending}`)
  const [selected, setSelected] = useState<ExpenseDoc | null>(null)
  const [adding, setAdding] = useState(false)

  return (
    <div className="stack-lg">
      <div className="row-between">
        <div>
          <h2>Витрати</h2>
          <p className="muted small">Усього: <strong className="num">{formatUah(f.totals.spent)}</strong></p>
        </div>
        <Button size="sm" onClick={() => setAdding(true)} disabled={f.status === 'completed'}>
          <Icon name="plus" size={18} /> Додати
        </Button>
      </div>

      {list.loading ? (
        <Skeleton height={64} radius={16} />
      ) : list.items.length === 0 ? (
        <div className="card">
          <Empty icon="receipt" title="Витрат ще немає" text="Записуйте, на що йдуть гроші: з описом і посиланнями на чеки. Видимість налаштовується окремо." />
        </div>
      ) : (
        <div className="card card-flush list">
          {list.items.map((e) => (
            <button key={e.id} type="button" className="list-row" onClick={() => setSelected(e)} style={{ opacity: e.state === 'rejected' ? 0.55 : 1 }}>
              <div className="avatar">
                <Icon name="receipt" />
              </div>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="truncate" style={{ fontWeight: 650 }}>{e.title}</div>
                <div className="small muted row" style={{ gap: 6 }}>
                  {formatDate(e.spentAt)}
                  {e.state === 'unconfirmed' && <Chip tone="warning">нерозібране</Chip>}
                  {e.state === 'rejected' && <Chip tone="danger">відхилено</Chip>}
                </div>
              </div>
              <strong className="num" style={{ textDecoration: e.state === 'rejected' ? 'line-through' : undefined }}>{formatUah(e.amount)}</strong>
            </button>
          ))}
        </div>
      )}
      {list.hasMore && (
        <Button variant="secondary" loading={list.loadingMore} onClick={list.loadMore}>
          Показати ще
        </Button>
      )}

      <ExpenseSheet expense={selected} f={f} onClose={() => setSelected(null)} onChanged={list.reload} />
      <AddExpenseSheet open={adding} onClose={() => setAdding(false)} f={f} onDone={list.reload} />
    </div>
  )
}
