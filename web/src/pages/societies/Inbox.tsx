import { orderBy } from 'firebase/firestore'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import type { InboxDoc } from '@zbyraika/shared'
import { api } from '../../api'
import { formatUah } from '@zbyraika/shared'
import { formatDateTime } from '../../lib/format'
import { useLiveList } from '../../lib/useDoc'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { TextField } from '../../ui/Inputs'
import { Sheet } from '../../ui/Sheet'
import { useProfileNick } from './nick'

/**
 * Вхідний ящик користувача (поки тільки запрошення в товариства). Після входу з підтвердженим email один раз
 * за сесію просимо сервер покласти сюди запрошення, видані на цю пошту.
 */
export function useSocietyInbox(uid: string): { items: InboxDoc[]; loading: boolean } {
  const { verified } = useAuth()
  const list = useLiveList<InboxDoc>(`users/${uid}/inbox`, [orderBy('createdAt', 'desc')], uid)
  useEffect(() => {
    if (!verified) return
    const flag = `zb.inviteSync.${uid}`
    try {
      if (sessionStorage.getItem(flag)) return
      sessionStorage.setItem(flag, '1')
    } catch {
      // Сховища немає (приватне вікно): синхронізуємо щоразу, це дешево.
    }
    void api.societySyncInvites({}).catch(() => undefined)
  }, [uid, verified])
  return list
}

function AcceptSheet({ item, onClose }: { item: InboxDoc | null; onClose: () => void }) {
  const { user } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const profileNick = useProfileNick(user?.uid ?? null)
  const [nick, setNick] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (item) setNick(profileNick ?? user?.displayName ?? user?.email?.split('@')[0] ?? '')
  }, [item, profileNick, user])

  const accept = () => {
    if (!item) return
    setBusy(true)
    api
      .societyInboxAccept({ id: item.id, nick: nick.trim() || undefined })
      .then((result) => {
        toast.show(`Ви приєдналися до «${item.title}»`, 'success')
        onClose()
        navigate(`/${result.sid}`)
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={item !== null} onClose={onClose} title="Приєднатися до товариства">
      <div className="stack-lg">
        <p className="muted">
          {item?.fromNick ? `${item.fromNick} запрошує вас` : 'Вас запрошують'} до товариства «{item?.title}». Учасники бачать склад і ваш нік у цьому товаристві; публічної сторінки немає.
        </p>
        <TextField label="Ваш нік у цьому товаристві" value={nick} onChange={(event) => setNick(event.target.value)} maxLength={40} />
        <Button block loading={busy} disabled={nick.trim() === ''} onClick={accept}>
          Підтвердити участь
        </Button>
      </div>
    </Sheet>
  )
}

/** Запрошення в товариства: людина сама підтверджує участь або відмовляється. */
export function SocietyInbox({ uid }: { uid: string }) {
  const toast = useToast()
  const inbox = useSocietyInbox(uid)
  const [accepting, setAccepting] = useState<InboxDoc | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  if (inbox.items.length === 0) return null

  const decline = (item: InboxDoc) => {
    setBusyId(item.id)
    api
      .societyInboxDecline({ id: item.id })
      .then(() => toast.show('Запрошення відхилено'))
      .catch(toast.error)
      .finally(() => setBusyId(null))
  }

  return (
    <div className="stack" aria-label="Запрошення в товариства">
      {inbox.items.map((item) => {
        const invite = item.kind === 'society.invite'
        const heading =
          item.kind === 'vote.open'
            ? `Голосування: «${item.title}»`
            : item.kind === 'society.settlement'
            ? item.settled
              ? `${item.fromNick} повернув(ла) ${formatUah(item.amount ?? 0)} («${item.title}»)`
              : `${item.fromNick} каже, що повернув(ла) ${formatUah(item.amount ?? 0)} («${item.title}»)`
            : `Запрошення в «${item.title}»`
        const sub =
          item.kind === 'vote.open'
            ? `${item.fromNick} пропонує ${formatUah(item.amount ?? 0)}${item.closesAt ? (item.closesAt > Date.now() ? ` · до ${formatDateTime(item.closesAt)}` : ' · голосування закрите') : ''}`
            : item.kind === 'society.settlement'
            ? item.settled
              ? 'Враховано автоматично: ви вимкнули підтвердження'
              : 'Підтвердіть або відхиліть на вкладці «Баланс»'
            : item.fromNick
              ? `Запрошує ${item.fromNick}`
              : 'Товариство'
        return (
          <div key={item.id} className="card stack" style={{ gap: 10 }}>
            <div className="row">
              <div className="avatar">
                <Icon name={item.kind === 'society.invite' ? 'users' : 'cash'} />
              </div>
              <div className="grow" style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 650 }}>{heading}</div>
                <div className="small muted">{sub}</div>
              </div>
            </div>
            <div className="row" style={{ gap: 8 }}>
              {invite ? (
                <Button size="sm" onClick={() => setAccepting(item)}>
                  Прийняти
                </Button>
              ) : (
                <Link to={item.kind === 'vote.open' ? `/vote/${item.sid}/${item.voteId ?? ''}` : `/${item.sid}`} className="btn btn-sm">
                  Відкрити
                </Link>
              )}
              <Button size="sm" variant="secondary" loading={busyId === item.id} onClick={() => decline(item)}>
                {invite ? 'Відхилити' : 'Приховати'}
              </Button>
            </div>
          </div>
        )
      })}
      <AcceptSheet item={accepting} onClose={() => setAccepting(null)} />
    </div>
  )
}
