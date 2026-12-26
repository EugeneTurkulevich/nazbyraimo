import { orderBy } from 'firebase/firestore'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import type { MembershipDoc } from '@zbyraika/shared'
import { api } from '../api'
import { extractCode } from '../lib/codes'
import { invalidateDoc, usePagedList } from '../lib/useDoc'
import { useToast } from '../state/ToastContext'
import { Button, ConfirmButton } from '../ui/Button'
import { EmbedBlock } from '../ui/EmbedBlock'
import { Chip, Skeleton } from '../ui/Feedback'
import { Icon } from '../ui/Icon'
import { TextField } from '../ui/Inputs'
import { Sheet } from '../ui/Sheet'
import { SocietyInbox } from './societies/Inbox'

/** Додати збір у список за кодом чи посиланням. Відмітка лише ваша: власник збору її не бачить. */
function AddSheet({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: () => void }) {
  const toast = useToast()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const code = extractCode(value)
    if (!code || !code.startsWith('0')) {
      toast.show('Це не схоже на код збору. Він починається з цифри 0', 'error')
      return
    }
    setBusy(true)
    api
      .membershipAdd({ fid: code })
      .then((result) => {
        toast.show(result.added ? 'Збір додано до вашого списку' : 'Цей збір уже у вашому списку', result.added ? 'success' : 'info')
        setValue('')
        onAdded()
        onClose()
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={open} onClose={onClose} title="Додати збір у список">
      <form className="stack-lg" onSubmit={submit}>
        <p className="muted">
          Вставте код або посилання на збір. Це ваша особиста відмітка: організатор її не бачить і вона нічого не відкриває. Дані для учасників зʼявляться лише після приєднання за кодом із чека.
        </p>
        <TextField label="Код або посилання на збір" placeholder="0abc… або посилання" value={value} onChange={(event) => setValue(event.target.value)} autoCapitalize="off" autoCorrect="off" autoFocus />
        <Button type="submit" block loading={busy} disabled={!value.trim()}>
          Додати
        </Button>
      </form>
    </Sheet>
  )
}

/**
 * Особистий розділ «Де я учасник»: збори, до яких приєднались за чеком, і власні відмітки (для тих, де лише
 * плануєте брати участь чи хочете лишитись анонімним). Приватний: його бачите лише ви.
 */
export function MyMemberships({ uid }: { uid: string }) {
  const toast = useToast()
  const list = usePagedList<MembershipDoc>(`users/${uid}/memberships`, [orderBy('joinedAt', 'desc')], uid)
  const [adding, setAdding] = useState(false)
  const [embedding, setEmbedding] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const remove = (m: MembershipDoc) => {
    setBusyId(m.fid)
    api
      .membershipRemove({ fid: m.fid })
      .then(() => {
        invalidateDoc(`users/${uid}/memberships/${m.fid}`, `fundraisers/${m.fid}/views/participants`)
        toast.show(m.source === 'manual' ? 'Прибрано зі списку' : 'Ви покинули збір')
        list.reload()
      })
      .catch(toast.error)
      .finally(() => setBusyId(null))
  }

  return (
    <section className="stack" aria-labelledby="my-member">
      <div className="row-between">
        <h2 id="my-member">Де я учасник</h2>
        <button type="button" className="small" style={{ fontWeight: 700, color: 'var(--primary)' }} onClick={() => setAdding(true)}>
          + Додати збір
        </button>
      </div>
      <SocietyInbox uid={uid} />
      <button type="button" className="small muted" style={{ alignSelf: 'flex-start' }} onClick={() => setEmbedding(true)}>
        Вбудувати цей список на сайт
      </button>
      {list.loading ? (
        <Skeleton height={64} radius={16} />
      ) : list.items.length === 0 ? (
        <p className="muted small">Поки жодного. Приєднайтесь до збору за кодом із чека або додайте збір у список за кодом чи посиланням.</p>
      ) : (
        <div className="card card-flush list">
          {list.items.map((m) => {
            const manual = m.source === 'manual'
            const viaSociety = m.source === 'society'
            return (
              <div key={m.fid} className="list-row" style={{ gap: 8 }}>
                <Link to={`/${m.fid}`} className="row grow" style={{ color: 'inherit', minWidth: 0 }}>
                  <div className="avatar">
                    <Icon name="users" />
                  </div>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="truncate" style={{ fontWeight: 650 }}>{m.title}</div>
                    {m.participant ? <div className="small muted">{m.participant.name}</div> : <div className="small muted">{manual ? 'Відмітка в списку' : 'Ви учасник'}</div>}
                  </div>
                </Link>
                {manual && <Chip>відмічено</Chip>}
                {viaSociety && <Chip tone="info">через товариство</Chip>}
                {!viaSociety && <ConfirmButton
                  size="sm"
                  label={<Icon name="trash" size={18} />}
                  confirmLabel={manual ? 'Прибрати?' : 'Покинути?'}
                  aria-label={manual ? 'Прибрати зі списку' : 'Покинути збір'}
                  loading={busyId === m.fid}
                  onConfirm={() => remove(m)}
                />}
              </div>
            )
          })}
        </div>
      )}
      {list.hasMore && (
        <Button variant="secondary" loading={list.loadingMore} onClick={list.loadMore}>
          Показати ще
        </Button>
      )}
      <AddSheet open={adding} onClose={() => setAdding(false)} onAdded={list.reload} />
      <Sheet open={embedding} onClose={() => setEmbedding(false)} title="Вбудувати «Де я учасник»">
        {embedding && <EmbedBlock target="me" title="Де я учасник" />}
      </Sheet>
    </section>
  )
}
