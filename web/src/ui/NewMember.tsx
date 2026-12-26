import { useState } from 'react'
import { api } from '../api'
import { useToast } from '../state/ToastContext'
import { Button } from './Button'
import { Icon } from './Icon'
import { TextField } from './Inputs'

/**
 * «Новий член» (`IDEAS.md`, п. 26): у збору на товариство людину, якої ще немає в складі, можна додати прямо під час
 * внеску. Вона з'являється в товаристві як ім'я (без акаунта) і одразу в складі всіх зборів цього товариства;
 * участь підтвердить пізніше сама (код із чека чи запрошення). Додавати може лише учасник товариства.
 */
export function NewMember({ societyId, onAdded }: { societyId: string; onAdded: (member: { key: string; name: string }) => void }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [nick, setNick] = useState('')
  const [busy, setBusy] = useState(false)

  const add = () => {
    const name = nick.trim()
    if (!name) return
    setBusy(true)
    api
      .societyAddNames({ sid: societyId, names: [name] })
      .then(({ keys }) => {
        const key = keys[0]
        if (!key) return
        toast.show('Нового члена додано в товариство', 'success')
        setNick('')
        setOpen(false)
        onAdded({ key, name })
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  if (!open) {
    return (
      <button type="button" className="small" style={{ alignSelf: 'flex-start', fontWeight: 700, color: 'var(--primary)' }} onClick={() => setOpen(true)}>
        <Icon name="plus" size={14} /> Новий член товариства
      </button>
    )
  }
  return (
    <div className="stack" style={{ gap: 8 }}>
      <TextField label="Нік нового члена" value={nick} onChange={(event) => setNick(event.target.value)} maxLength={40} autoFocus hint="Додасться в товариство й у склад усіх його зборів. Участь людина підтвердить сама пізніше." />
      <div className="row" style={{ gap: 8 }}>
        <Button size="sm" loading={busy} disabled={nick.trim() === ''} onClick={add}>
          Додати
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setOpen(false)}>
          Скасувати
        </Button>
      </div>
    </div>
  )
}
