import { useState } from 'react'
import { api } from '../../api'
import { invalidateDoc, useDoc } from '../../lib/useDoc'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { TextField } from '../../ui/Inputs'

/** Нік профілю (глобальний): `users/{uid}.nick`, null - не задано. */
export function useProfileNick(uid: string | null): string | null {
  const profile = useDoc<{ nick?: string }>(uid ? `users/${uid}` : null, 5 * 60_000)
  const nick = profile.data?.nick
  return typeof nick === 'string' && nick.trim() ? nick : null
}

/** Картка «Нік у товариствах» у профілі. */
export function NickCard({ uid, fallback }: { uid: string; fallback: string }) {
  const toast = useToast()
  const saved = useProfileNick(uid)
  const [value, setValue] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const shown = value ?? saved ?? fallback

  const save = () => {
    setBusy(true)
    api
      .profileNickSet({ nick: shown.trim() })
      .then(() => {
        invalidateDoc(`users/${uid}`)
        setValue(null)
        toast.show('Нік збережено', 'success')
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <section className="card stack" aria-labelledby="my-nick">
      <h3 id="my-nick">Нік у товариствах</h3>
      <TextField
        aria-label="Нік у товариствах"
        value={shown}
        onChange={(event) => setValue(event.target.value)}
        maxLength={40}
        hint="Підставляється, коли ви вступаєте до товариства чи створюєте його. У кожному товаристві можна обрати свій."
      />
      {value !== null && value.trim() !== (saved ?? fallback) && (
        <Button size="sm" loading={busy} disabled={value.trim() === ''} onClick={save}>
          Зберегти нік
        </Button>
      )}
    </section>
  )
}
