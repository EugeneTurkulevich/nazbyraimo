import { useEffect, useState } from 'react'
import type { SocietyOffer } from '@zbyraika/shared'
import { api } from '../../api'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { TextField } from '../../ui/Inputs'
import { Sheet } from '../../ui/Sheet'

/**
 * Пропозиція після введення коду чека: платіж привʼязано до імені в товаристві, а людина ще не учасник
 * (розділ 17.4). До підтвердження показується лише назва товариства й нік. `onDone(sid)` - підтверджено
 * (`null` - «не зараз»).
 */
export function SocietyOfferSheet({ offer, code, onDone }: { offer: SocietyOffer | null; code: string; onDone: (sid: string | null) => void }) {
  const toast = useToast()
  const [nick, setNick] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (offer) setNick(offer.nick)
  }, [offer])

  const confirm = () => {
    if (!offer) return
    setBusy(true)
    api
      .societyReceiptConfirm({ code, nick: nick.trim() || undefined })
      .then((result) => {
        toast.show(`Ви в товаристві «${offer.title}»`, 'success')
        onDone(result.sid)
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={offer !== null} onClose={() => onDone(null)} title="Підтвердити участь">
      <div className="stack-lg">
        <p>
          Ви - «{offer?.nick}» у товаристві «{offer?.title}». Підтвердити участь?
        </p>
        <TextField label="Ваш нік у товаристві" value={nick} onChange={(event) => setNick(event.target.value)} maxLength={40} hint="Його бачитимуть інші учасники" />
        <Button block loading={busy} disabled={nick.trim() === ''} onClick={confirm}>
          Це я, підтвердити
        </Button>
        <Button block variant="secondary" onClick={() => onDone(null)}>
          Не зараз
        </Button>
      </div>
    </Sheet>
  )
}
