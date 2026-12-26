import { orderBy, where } from 'firebase/firestore'
import { useEffect, useMemo, useState } from 'react'
import { autoAcceptCount, confirmationNeeded, formatUah, type DebtDoc, type LedgerDoc, type PurchaseDoc, type SettlementDoc, type SocietyDoc, type SocietySlot } from '@zbyraika/shared'
import { api } from '../../api'
import { formatDate, formatDateTime, plural } from '../../lib/format'
import { useLiveList, usePagedList } from '../../lib/useDoc'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { Chip, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { Switch } from '../../ui/Inputs'
import { PurchaseSheet } from './PurchaseSheet'
import { SettleSheet, type SettleTarget } from './Settle'

const LEDGER_LABELS: Record<LedgerDoc['kind'], string> = {
  purchase: 'Покупка',
  'purchase.edit': 'Зміна покупки',
  'purchase.cancel': 'Покупку скасовано',
  settlement: 'Повернення',
  netting: 'Взаємозалік',
  offset: 'Зарахування у збір',
}

interface Row {
  slot: SocietySlot
  amount: number
  /** `credit` - мені винні, `debt` - я винен. */
  direction: 'credit' | 'debt'
}

/** Чисті борги з боку поточного учасника: кожна пара документів - один контрагент. */
function rowsOf(debts: DebtDoc[], society: SocietyDoc, myKey: string): Row[] {
  const rows: Row[] = []
  for (const d of debts) {
    const iAmLo = d.lo === myKey
    const other = society.slots.find((slot) => slot.key === (iAmLo ? d.hi : d.lo))
    if (!other || d.net === 0) continue
    const iOwe = d.net > 0 ? iAmLo : !iAmLo
    rows.push({ slot: other, amount: Math.abs(d.net), direction: iOwe ? 'debt' : 'credit' })
  }
  return rows.sort((a, b) => b.amount - a.amount)
}

/**
 * Особисте «моє підтвердження не треба» (на прийом): повернення боргів мені враховуються одразу. Діє лише на мої
 * надходження, тож згоди інших не потребує; новий учасник за замовчуванням підтверджує.
 */
function AcceptSetting({ society, mine }: { society: SocietyDoc; mine: SocietySlot }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const counts = autoAcceptCount(society.slots)
  const on = mine.autoAccept === true

  const change = (autoAccept: boolean) => {
    setBusy(true)
    api
      .societyAcceptSet({ sid: society.id, autoAccept })
      .then((result) =>
        toast.show(
          autoAccept
            ? result.applied > 0
              ? `Підтвердження вимкнено. Враховано запитів, що чекали: ${result.applied}`
              : 'Підтвердження вимкнено: повернення вам враховуються одразу'
            : 'Підтвердження знову потрібні',
          'success',
        ),
      )
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <section className="card stack" aria-labelledby="bal-conf">
      <h3 id="bal-conf">Підтвердження повернень мені</h3>
      <Switch
        checked={on}
        onChange={(value) => !busy && change(value)}
        label="Моє підтвердження не треба"
        description={
          on
            ? 'Коли хтось відмічає, що повернув вам борг, це враховується одразу, без вашого підтвердження.'
            : 'Зараз повернення вам враховується, коли ви його підтвердите (або відсканували QR). Можна вимкнути: тоді воно враховуватиметься одразу.'
        }
      />
      <p className="field-hint">
        Це лише ваше налаштування: воно не змінює правил для інших. Без підтверджень зараз {counts.off} з {counts.total} учасників
        {counts.total > 0 && counts.off === counts.total ? ': у цьому товаристві підтверджень немає ні в кого' : ''}. Згода людини на власний вступ у товариство - її дія, а не підтвердження: цей перемикач її не стосується.
      </p>
    </section>
  )
}

function PurchaseRow({ purchase, society, mine, uid, onEdit }: { purchase: PurchaseDoc; society: SocietyDoc; mine: SocietySlot; uid: string; onEdit: (purchase: PurchaseDoc) => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const payer = society.slots.find((slot) => slot.key === purchase.payerKey)
  const mineShare = purchase.shares[mine.key]
  const isPayer = purchase.payerKey === mine.key
  // Витрату спільного збору може змінити й той, хто її записав (платником міг бути інший).
  const canEdit = isPayer || (Boolean(purchase.fid) && purchase.createdByUid === uid)
  const cancelled = purchase.state === 'cancelled'
  const names = Object.keys(purchase.shares).map((key) => society.slots.find((slot) => slot.key === key)?.nick ?? '?')

  return (
    <div className="list-row" style={{ alignItems: 'flex-start', gap: 10, opacity: cancelled ? 0.6 : 1 }}>
      <div className="avatar">
        <Icon name="receipt" />
      </div>
      <div className="grow" style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 650, textDecoration: cancelled ? 'line-through' : undefined }}>{purchase.title}</div>
        <div className="small muted">
          {payer?.nick ?? '?'} заплатив(ла) {formatUah(purchase.total)} · {formatDate(purchase.paidAt)}
        </div>
        <div className="small muted truncate">
          Поділено: {names.join(', ')}
          {!isPayer && mineShare ? ` · ваша частка ${formatUah(mineShare)}` : ''}
        </div>
        {purchase.history.length > 0 && <div className="small muted">Змінено {purchase.history.length} {plural(purchase.history.length, ['раз', 'рази', 'разів'])}</div>}
      </div>
      {purchase.fid && <Chip tone="info">збір</Chip>}
      {cancelled && <Chip>скасовано</Chip>}
      {canEdit && !cancelled && (
        <div className="row" style={{ gap: 6 }}>
          <Button size="sm" variant="secondary" aria-label={purchase.fid ? 'Змінити витрату' : 'Змінити покупку'} onClick={() => onEdit(purchase)}>
            <Icon name="edit" size={16} />
          </Button>
          <ConfirmButton
            size="sm"
            label={<Icon name="trash" size={16} />}
            confirmLabel="Скасувати?"
            aria-label={purchase.fid ? 'Скасувати витрату' : 'Скасувати покупку'}
            loading={busy}
            onConfirm={() => {
              setBusy(true)
              api
                .purchaseCancel({ sid: society.id, pid: purchase.id })
                .then(() => toast.show('Покупку скасовано, борги перераховано'))
                .catch(toast.error)
                .finally(() => setBusy(false))
            }}
          />
        </div>
      )}
    </div>
  )
}

function LedgerList({ society, uid }: { society: SocietyDoc; uid: string }) {
  const ledger = usePagedList<LedgerDoc>(`societies/${society.id}/ledger`, [where('viewerUids', 'array-contains', uid), orderBy('at', 'desc')], `${society.id}-${uid}`, 20)
  const nick = (key: string) => society.slots.find((slot) => slot.key === key)?.nick ?? '?'
  if (ledger.loading) return <Skeleton height={48} radius={14} />
  if (ledger.items.length === 0) return <p className="muted small">Записів поки немає.</p>
  return (
    <div className="stack">
      <div className="card card-flush list">
        {ledger.items.map((entry) => (
          <div key={entry.id} className="list-row" style={{ gap: 10 }}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600 }}>
                {LEDGER_LABELS[entry.kind]}
                {entry.title && entry.kind !== 'netting' ? `: ${entry.title}` : ''}
              </div>
              <div className="small muted">
                {nick(entry.from)} → {nick(entry.to)} · {formatDateTime(entry.at)}
              </div>
            </div>
            <span className="num" style={{ fontWeight: 650, color: entry.amount < 0 ? 'var(--success)' : undefined }}>
              {entry.amount > 0 ? '+' : ''}
              {formatUah(entry.amount)}
            </span>
          </div>
        ))}
      </div>
      {ledger.hasMore && (
        <Button variant="secondary" loading={ledger.loadingMore} onClick={ledger.loadMore}>
          Показати ще
        </Button>
      )}
    </div>
  )
}

/** Вкладка «Баланс»: борги за контрагентами, запити на підтвердження, покупки, перемикач підтверджень, реєстр. */
export function BalanceTab({ society, mine, uid }: { society: SocietyDoc; mine: SocietySlot; uid: string }) {
  const toast = useToast()
  const key = `${society.id}-${uid}`
  const base = `societies/${society.id}`
  const debts = useLiveList<DebtDoc>(`${base}/debts`, [where('viewerUids', 'array-contains', uid)], key)
  const purchases = useLiveList<PurchaseDoc>(`${base}/purchases`, [where('viewerUids', 'array-contains', uid), orderBy('paidAt', 'desc')], key)
  const pending = useLiveList<SettlementDoc>(`${base}/settlements`, [where('viewerUids', 'array-contains', uid), where('state', '==', 'pending')], key)
  const [purchase, setPurchase] = useState<{ open: boolean; editing: PurchaseDoc | null }>({ open: false, editing: null })
  const [settle, setSettle] = useState<SettleTarget | null>(null)
  const [history, setHistory] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  // З часом починаються нові періоди зборів: перерахунок взаємозаліку при відкритті (нічого не змінює, якщо зводити нічого).
  useEffect(() => {
    void api.societyNet({ sid: society.id }).catch(() => undefined)
  }, [society.id])

  const rows = useMemo(() => rowsOf(debts.items, society, mine.key), [debts.items, society, mine.key])
  const credit = rows.filter((row) => row.direction === 'credit').reduce((sum, row) => sum + row.amount, 0)
  const debt = rows.filter((row) => row.direction === 'debt').reduce((sum, row) => sum + row.amount, 0)
  const nick = (slotKey: string) => society.slots.find((slot) => slot.key === slotKey)?.nick ?? '?'
  const incoming = pending.items.filter((st) => st.responsibleUid === uid && st.via !== 'qr')
  const outgoing = pending.items.filter((st) => st.from === mine.key && (st.via !== 'qr' || (st.expiresAt ?? 0) > Date.now()))

  const act = (id: string, request: Promise<unknown>, message: string) => {
    setBusyId(id)
    request
      .then(() => toast.show(message, 'success'))
      .catch(toast.error)
      .finally(() => setBusyId(null))
  }

  return (
    <div className="stack-lg">
      <section className="card stack" aria-label="Мій баланс">
        <div className="row-between">
          <div>
            <div className="small muted">Вам винні</div>
            <div className="num" style={{ fontSize: 24, fontWeight: 750, color: credit > 0 ? 'var(--success)' : undefined }}>{formatUah(credit)}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="small muted">Ви винні</div>
            <div className="num" style={{ fontSize: 24, fontWeight: 750, color: debt > 0 ? 'var(--danger)' : undefined }}>{formatUah(debt)}</div>
          </div>
        </div>
        <p className="small muted">Борги в цьому товаристві зводяться автоматично: взаємні й циклічні зараховуються, лишається найменше пар.</p>
        <Button block onClick={() => setPurchase({ open: true, editing: null })}>
          <Icon name="plus" size={18} /> Додати покупку
        </Button>
      </section>

      {incoming.length > 0 && (
        <section className="stack" aria-labelledby="bal-req">
          <h2 id="bal-req">Чекають вашого підтвердження</h2>
          {incoming.map((st) => (
            <div key={st.id} className="card stack" style={{ gap: 10 }}>
              <div>
                <strong>{nick(st.from)}</strong> каже, що повернув(ла) {nick(st.to) === nick(mine.key) ? 'вам' : `для «${nick(st.to)}»`} <strong>{formatUah(st.amount)}</strong>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <Button size="sm" loading={busyId === st.id} onClick={() => act(st.id, api.settleConfirm({ sid: society.id, id: st.id }), 'Повернення враховано')}>
                  Отримав(ла), підтвердити
                </Button>
                <Button size="sm" variant="secondary" disabled={busyId === st.id} onClick={() => act(st.id, api.settleReject({ sid: society.id, id: st.id }), 'Запит відхилено')}>
                  Не отримав(ла)
                </Button>
              </div>
            </div>
          ))}
        </section>
      )}

      <section className="stack" aria-labelledby="bal-debts">
        <h2 id="bal-debts">Борги</h2>
        {debts.loading ? (
          <Skeleton height={64} radius={16} />
        ) : rows.length === 0 ? (
          <p className="muted small">Боргів немає. Додайте покупку, і тут з'являться розрахунки з тими, на кого її поділено.</p>
        ) : (
          <div className="card card-flush list">
            {rows.map((row) => (
              <div key={row.slot.key} className="list-row" style={{ gap: 10 }}>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="truncate" style={{ fontWeight: 650 }}>{row.slot.nick}</div>
                  <div className="small muted">{row.direction === 'credit' ? 'винен(на) вам' : 'ви винні'}</div>
                </div>
                <span className="num" style={{ fontWeight: 700, color: row.direction === 'credit' ? 'var(--success)' : 'var(--danger)' }}>{formatUah(row.amount)}</span>
                <Button size="sm" variant="secondary" onClick={() => setSettle({ sid: society.id, direction: row.direction, other: row.slot, max: row.amount, confirmations: confirmationNeeded(society.slots, row.slot.key) })}>
                  {row.direction === 'credit' ? 'Отримав(ла)' : 'Розрахуватись'}
                </Button>
              </div>
            ))}
          </div>
        )}
        {outgoing.length > 0 && (
          <div className="stack" style={{ gap: 6 }}>
            {outgoing.map((st) => (
              <div key={st.id} className="row-between small muted">
                <span>
                  {st.via === 'qr' ? 'QR для' : 'Чекає підтвердження:'} {nick(st.to)} · {formatUah(st.amount)}
                </span>
                <button type="button" className="small" style={{ fontWeight: 700, color: 'var(--primary)' }} disabled={busyId === st.id} onClick={() => act(st.id, api.settleCancel({ sid: society.id, id: st.id }), 'Запит відкликано')}>
                  Відкликати
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="stack" aria-labelledby="bal-purchases">
        <h2 id="bal-purchases">Покупки</h2>
        <p className="muted small">Покупку бачите ви й ті, на кого її поділено. Решта товариства її не бачить.</p>
        {purchases.loading ? (
          <Skeleton height={64} radius={16} />
        ) : purchases.items.length === 0 ? (
          <p className="muted small">Покупок поки немає.</p>
        ) : (
          <div className="card card-flush list">
            {purchases.items.map((item) => (
              <PurchaseRow key={item.id} purchase={item} society={society} mine={mine} uid={uid} onEdit={(editing) => setPurchase({ open: true, editing })} />
            ))}
          </div>
        )}
      </section>

      <AcceptSetting society={society} mine={mine} />

      <section className="stack">
        <button type="button" className="row-between card" onClick={() => setHistory((value) => !value)} aria-expanded={history} style={{ textAlign: 'left' }}>
          <div>
            <h3>Реєстр змін</h3>
            <p className="small muted">Покупки, повернення й взаємозалік, що стосуються вас</p>
          </div>
          <Icon name={history ? 'chevron-down' : 'chevron-right'} />
        </button>
        {history && <LedgerList society={society} uid={uid} />}
      </section>

      <PurchaseSheet open={purchase.open} onClose={() => setPurchase({ open: false, editing: null })} society={society} mine={mine} editing={purchase.editing} />
      <SettleSheet target={settle} onClose={() => setSettle(null)} />
    </div>
  )
}
