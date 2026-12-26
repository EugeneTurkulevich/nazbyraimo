import { useEffect, useState } from 'react'
import { formatUah, parseUah, SOCIETY_QR_MINUTES, type SocietySlot } from '@zbyraika/shared'
import { api } from '../../api'
import { useNow } from '../../lib/useNow'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { Icon } from '../../ui/Icon'
import { MoneyField } from '../../ui/Inputs'
import { QrCode } from '../../ui/QrCode'
import { Sheet } from '../../ui/Sheet'

export interface SettleTarget {
  sid: string
  /** `credit` - мені винні, відмічаю «отримав»; `debt` - я винен, повертаю. */
  direction: 'credit' | 'debt'
  other: SocietySlot
  /** Поточний борг пари, копійки. */
  max: number
  /** Кредитор не вимикав «моє підтвердження не треба»: відмітка боржника чекає його підтвердження. */
  confirmations: boolean
}

/** Адреса QR-повернення, яку кодує код. */
export const payUrl = (origin: string, token: string): string => `${origin}/pay/${token}`

/**
 * Повернення боргу. Гроші рухаються поза застосунком, тут лише фіксація. Боржник: основний шлях - показати QR кредитору
 * (той побачить «А передає вам X ₴» і підтвердить), або відмітити «я повернув»; кредитор: «отримав X» (одразу).
 */
export function SettleSheet({ target, onClose }: { target: SettleTarget | null; onClose: () => void }) {
  const toast = useToast()
  const now = useNow(15_000)
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState<'qr' | 'paid' | 'received' | null>(null)
  const [qr, setQr] = useState<{ token: string; expiresAt: number } | null>(null)

  useEffect(() => {
    if (target) {
      setAmount((target.max / 100).toFixed(2).replace('.', ',').replace(/,00$/, ''))
      setQr(null)
      setBusy(null)
    }
  }, [target])

  if (!target) return <Sheet open={false} onClose={onClose} title="Повернення" children={null} />
  const kop = parseUah(amount)
  const valid = kop !== null && kop > 0 && kop <= target.max

  const finish = (message: string) => {
    toast.show(message, 'success')
    setBusy(null)
    onClose()
  }
  const run = (kind: 'qr' | 'paid' | 'received') => {
    if (kop === null) return
    setBusy(kind)
    const done = (e: unknown) => {
      toast.error(e)
      setBusy(null)
    }
    if (kind === 'qr') {
      api
        .settleQr({ sid: target.sid, to: target.other.key, amount: kop })
        .then((result) => {
          setQr({ token: result.token, expiresAt: result.expiresAt })
          setBusy(null)
        })
        .catch(done)
    } else if (kind === 'paid') {
      api
        .settlePaid({ sid: target.sid, to: target.other.key, amount: kop })
        .then((result) => finish(result.applied ? 'Повернення враховано' : `Запит надіслано: ${target.other.nick} підтвердить, коли отримає`))
        .catch(done)
    } else {
      api
        .settleReceived({ sid: target.sid, from: target.other.key, amount: kop })
        .then(() => finish('Враховано: борг зменшено'))
        .catch(done)
    }
  }

  const minutes = qr ? Math.min(SOCIETY_QR_MINUTES, Math.max(1, Math.ceil((qr.expiresAt - now) / 60_000))) : 0

  return (
    <Sheet open onClose={onClose} title={target.direction === 'credit' ? 'Отримано гроші' : 'Розрахуватись'}>
      <div className="stack-lg">
        {qr ? (
          <div className="stack-lg" style={{ alignItems: 'center', textAlign: 'center' }}>
            <p className="muted">
              Покажіть цей QR людині, якій повертаєте гроші ({target.other.nick}): вона побачить «Ви передаєте {formatUah(kop ?? 0)}» і, порахувавши, підтвердить.
            </p>
            <QrCode text={payUrl(window.location.origin, qr.token)} label={`QR повернення ${formatUah(kop ?? 0)} для ${target.other.nick}`} />
            <p className="small muted">Одноразовий, діє ще близько {minutes} хв. Гроші передаються поза застосунком.</p>
            <Button block variant="secondary" onClick={onClose}>
              Готово
            </Button>
          </div>
        ) : (
          <>
            <p className="muted">
              {target.direction === 'credit'
                ? `${target.other.nick} винен(на) вам ${formatUah(target.max)}. Вкажіть, скільки отримали: борг зменшиться одразу.`
                : `Ви винні ${target.other.nick} ${formatUah(target.max)}. Гроші передаються поза застосунком, тут лише фіксація.`}
            </p>
            <MoneyField label="Сума, ₴" value={amount} onChange={setAmount} autoFocus error={kop !== null && kop > target.max ? `Не більше боргу: ${formatUah(target.max)}` : null} />
            {target.direction === 'credit' ? (
              <Button block loading={busy === 'received'} disabled={!valid} onClick={() => run('received')}>
                <Icon name="check" size={18} /> Отримав(ла)
              </Button>
            ) : (
              <>
                <Button block loading={busy === 'qr'} disabled={!valid} onClick={() => run('qr')}>
                  <Icon name="qr" size={18} /> Показати QR
                </Button>
                <Button block variant="secondary" loading={busy === 'paid'} disabled={!valid} onClick={() => run('paid')}>
                  Я повернув(ла)
                </Button>
                <p className="field-hint">
                  {target.confirmations
                    ? 'Відмітка «я повернув» чекає підтвердження того, кому ви повернули. З QR підтвердження займає мить.'
                    : `${target.other.nick} вимкнув(ла) підтвердження на прийом: відмітка враховується одразу.`}
                </p>
              </>
            )}
          </>
        )}
      </div>
    </Sheet>
  )
}
