import { orderBy } from 'firebase/firestore'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { MAX_SOCIETIES_PER_USER, type SocietyListItem } from '@zbyraika/shared'
import { api } from '../../api'
import { scanTargetFrom } from '../../lib/qr'
import { useLiveList } from '../../lib/useDoc'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { TextArea, TextField } from '../../ui/Inputs'
import { QrScanner } from '../../ui/QrScanner'
import { Sheet } from '../../ui/Sheet'
import { useProfileNick } from './nick'

function CreateSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, verified } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const profileNick = useProfileNick(user?.uid ?? null)
  const [title, setTitle] = useState('')
  const [nick, setNick] = useState('')
  const [names, setNames] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setTitle('')
    setNames('')
    setNick(profileNick ?? user?.displayName ?? user?.email?.split('@')[0] ?? '')
  }, [open, profileNick, user])

  const create = () => {
    setBusy(true)
    api
      .societyCreate({
        title: title.trim(),
        ...(nick.trim() ? { nick: nick.trim() } : {}),
        names: names.split('\n').map((line) => line.trim()).filter(Boolean),
      })
      .then((result) => {
        toast.show('Товариство створено', 'success')
        onClose()
        navigate(`/${result.sid}`)
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={open} onClose={onClose} title="Нове товариство">
      <div className="stack-lg">
        <p className="muted">
          Товариство - група людей з акаунтами: сусіди, колеги, клас. Ви стаєте його учасником автоматично, усі учасники рівні, а склад бачать лише вони.
        </p>
        <TextField label="Назва" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} placeholder="Наприклад, «Будинок 5»" autoFocus />
        <TextField label="Ваш нік у товаристві" value={nick} onChange={(event) => setNick(event.target.value)} maxLength={40} />
        <TextArea label="Додати імена зараз" hint="Необовʼязково. Кожне імʼя з нового рядка: людина стане учасником, коли сама підтвердить участь" value={names} onChange={(event) => setNames(event.target.value)} rows={3} />
        {!verified && <p className="field-error">Щоб створити товариство, підтвердьте email.</p>}
        <Button block loading={busy} disabled={title.trim() === '' || !verified} onClick={create}>
          Створити
        </Button>
      </div>
    </Sheet>
  )
}

/** Сканування QR-запрошення в самому застосунку. Приймаємо лише посилання `…/join/<токен>` нашого сайту. */
function ScanSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const [hint, setHint] = useState<string | null>(null)
  const done = useRef(false)

  useEffect(() => {
    if (open) {
      done.current = false
      setHint(null)
    }
  }, [open])

  return (
    <Sheet open={open} onClose={onClose} title="Сканувати QR">
      <div className="stack-lg">
        <p className="muted">Наведіть камеру на QR, який показує учасник товариства (запрошення) або той, хто повертає вам борг. Камера працює лише поки відкрито цей екран, зображення нікуди не надсилається.</p>
        {open && (
          <QrScanner
            onText={(text) => {
              if (done.current) return
              const target = scanTargetFrom(text, window.location.origin)
              if (!target) {
                setHint('Це не QR Збирайки')
                return
              }
              done.current = true
              onClose()
              navigate(`/${target.kind}/${target.token}`)
            }}
          />
        )}
        {hint && <p className="field-error" role="alert">{hint}</p>}
      </div>
    </Sheet>
  )
}

/** Розділ «Товариства» на головній: мої товариства, створення й сканування QR. */
export function SocietiesSection({ uid }: { uid: string }) {
  const list = useLiveList<SocietyListItem>(`users/${uid}/societies`, [orderBy('joinedAt', 'desc')], uid)
  const [creating, setCreating] = useState(false)
  const [scanning, setScanning] = useState(false)

  return (
    <section className="stack" aria-labelledby="my-societies">
      <div className="row-between">
        <h2 id="my-societies">Товариства</h2>
        <button type="button" className="small" style={{ fontWeight: 700, color: 'var(--primary)' }} onClick={() => setCreating(true)} disabled={list.items.length >= MAX_SOCIETIES_PER_USER}>
          + Нове
        </button>
      </div>
      {list.loading ? (
        <Skeleton height={64} radius={20} />
      ) : list.items.length === 0 ? (
        <p className="muted small">Товариство - це група людей з акаунтами, наприклад сусіди чи колеги. Створіть своє або відскануйте QR, який вам покажуть.</p>
      ) : (
        <div className="card card-flush list">
          {list.items.map((item) => (
            <Link key={item.sid} to={`/${item.sid}`} className="list-row" style={{ color: 'inherit' }}>
              <div className="avatar">
                <Icon name="users" />
              </div>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="truncate" style={{ fontWeight: 650 }}>{item.title}</div>
                <div className="small muted truncate">Ви: {item.nick}</div>
              </div>
              <Icon name="chevron-right" className="faint" />
            </Link>
          ))}
        </div>
      )}
      <Button variant="secondary" onClick={() => setScanning(true)}>
        <Icon name="camera" size={18} /> Сканувати QR
      </Button>
      <CreateSheet open={creating} onClose={() => setCreating(false)} />
      <ScanSheet open={scanning} onClose={() => setScanning(false)} />
    </section>
  )
}
