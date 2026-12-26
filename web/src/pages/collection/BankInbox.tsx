import { limit, orderBy, where } from 'firebase/firestore'
import { useState } from 'react'
import { formatUah, type CollectionBankItemDoc, type CollectionDoc } from '@zbyraika/shared'
import { api } from '../../api'
import { formatDateTime } from '../../lib/format'
import { useLiveList } from '../../lib/useDoc'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { Chip, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { Segmented } from '../../ui/Inputs'
import { Sheet } from '../../ui/Sheet'
import { SplitForm } from '../manage/SplitForm'

type Filter = CollectionBankItemDoc['state']

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'unallocated', label: 'Нерозібране' },
  { value: 'allocated', label: 'Розібране' },
  { value: 'dismissed', label: 'Не наші' },
]

const EMPTY: Record<Filter, string> = {
  unallocated: 'Усе розібрано. Нові операції банки зʼявляться тут.',
  allocated: 'Розподілених операцій ще немає.',
  dismissed: 'Відхилених операцій немає.',
}

function allocationText(item: CollectionBankItemDoc): string {
  if (item.allocation?.kind === 'contribution') return 'Розподілено як внесок між зборами'
  if (item.allocation?.kind === 'expenses') return `Розподілено як витрати: ${item.allocation.parts.length} ${item.allocation.parts.length === 1 ? 'збір' : 'збори'}`
  return ''
}

/**
 * Операції банок колекції. Поповнення розподіляється між зборами колекції як внесок з одним чеком,
 * зняття - як витрати; операцію, що не стосується зборів, можна відхилити; розподіл скасовується цілком.
 */
export function BankInbox({ c, uid }: { c: CollectionDoc; uid: string }) {
  const toast = useToast()
  const [filter, setFilter] = useState<Filter>('unallocated')
  const [selected, setSelected] = useState<CollectionBankItemDoc | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const list = useLiveList<CollectionBankItemDoc>(
    `collections/${c.id}/bankItems`,
    [where('ownerUid', '==', uid), where('state', '==', filter), orderBy('time', 'desc'), limit(50)],
    `${c.id}:${filter}`,
  )

  const run = (id: string, action: () => Promise<unknown>, message: string) => {
    setBusyId(id)
    action()
      .then(() => toast.show(message, 'success'))
      .catch(toast.error)
      .finally(() => setBusyId(null))
  }

  if ((c.jars ?? []).length === 0 && (c.pending ?? 0) === 0) return null

  return (
    <section className="card stack-lg" aria-labelledby="bank-inbox-title">
      <div className="row-between">
        <h2 id="bank-inbox-title">Операції банки</h2>
        {(c.pending ?? 0) > 0 && <Chip tone="warning">{c.pending}</Chip>}
      </div>
      <p className="muted small">
        Гроші вже на банці, але ще не належать жодному зборові. Розподіліть кожну операцію між зборами колекції: поповнення стане внеском, зняття - витратами.
      </p>
      <Segmented label="Показати" value={filter} options={FILTERS} onChange={setFilter} />
      {list.loading ? (
        <Skeleton height={80} radius={16} />
      ) : list.items.length === 0 ? (
        <p className="muted small">{EMPTY[filter]}</p>
      ) : (
        <div className="stack">
          {list.items.map((item) => {
            const income = item.amount > 0
            return (
              <div key={item.id} className="card stack" style={{ gap: 10 }}>
                <div className="row-between">
                  <div className="row" style={{ minWidth: 0 }}>
                    <div className="avatar" style={{ background: income ? 'var(--success-soft)' : 'var(--warning-soft)', color: income ? 'var(--success)' : 'var(--warning)' }}>
                      <Icon name={income ? 'jar' : 'receipt'} />
                    </div>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <strong className="num" style={{ fontSize: 18 }}>
                        {income ? '+' : '-'}
                        {formatUah(Math.abs(item.amount))}
                      </strong>
                      <div className="small muted truncate">{[item.description, item.comment].filter(Boolean).join(' - ') || 'Без опису'}</div>
                    </div>
                  </div>
                  <span className="small faint">{formatDateTime(item.time)}</span>
                </div>
                {item.state === 'allocated' && <div className="small muted">{allocationText(item)}</div>}
                <div className="row">
                  {item.state === 'unallocated' && (
                    <>
                      <Button size="sm" className="grow" onClick={() => setSelected(item)}>
                        Розподілити
                      </Button>
                      <ConfirmButton
                        size="sm"
                        label="Не наша"
                        confirmLabel="Точно?"
                        loading={busyId === item.id}
                        onConfirm={() => run(item.id, () => api.bankItemDismiss({ cid: c.id, itemId: item.id, dismissed: true }), 'Операцію прибрано з нерозібраного')}
                      />
                    </>
                  )}
                  {item.state === 'allocated' && (
                    <ConfirmButton
                      size="sm"
                      block
                      label="Скасувати розподіл"
                      confirmLabel="Точно? Платежі й витрати буде скасовано"
                      loading={busyId === item.id}
                      onConfirm={() => run(item.id, () => api.bankItemUndo({ cid: c.id, itemId: item.id }), 'Розподіл скасовано, операція знову нерозібрана')}
                    />
                  )}
                  {item.state === 'dismissed' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="grow"
                      loading={busyId === item.id}
                      onClick={() => run(item.id, () => api.bankItemDismiss({ cid: c.id, itemId: item.id, dismissed: false }), 'Операцію повернуто в нерозібране')}
                    >
                      Повернути в нерозібране
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <Sheet open={selected !== null} onClose={() => setSelected(null)} title="Розподілити між зборами">
        {selected && <SplitForm key={selected.id} bank={{ cid: c.id, item: selected, fundIds: c.fundraiserIds }} onDone={() => undefined} onClose={() => setSelected(null)} />}
      </Sheet>
    </section>
  )
}
