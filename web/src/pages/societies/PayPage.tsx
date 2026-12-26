import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { formatUah, type SettlementPreview } from '@zbyraika/shared'
import { api } from '../../api'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { Empty, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { Page, TopBar } from '../../ui/Layout'

/**
 * `/pay/<токен>`: кредитор відсканував QR повернення. Сторінка показує явний текст «А передає вам X ₴» (суму й сторони
 * бере сервер зі свого запису), а підтвердити може лише акаунт того, кому повертають; токен одноразовий.
 */
export function PayPage() {
  const { token = '' } = useParams()
  const { user, ready } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [preview, setPreview] = useState<SettlementPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!ready || !user) return
    let cancelled = false
    api
      .settlePreview({ token })
      .then((result) => !cancelled && setPreview(result))
      .catch((e: Error) => !cancelled && setError(e.message))
    return () => {
      cancelled = true
    }
  }, [ready, user, token])

  const confirm = () => {
    setBusy(true)
    api
      .settleConfirmQr({ token })
      .then((result) => {
        toast.show('Повернення враховано', 'success')
        navigate(`/${result.sid}`, { replace: true })
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <>
      <TopBar back="/" title="Повернення боргу" />
      <Page nav={false}>
        {!ready ? (
          <Skeleton height={220} radius={20} />
        ) : !user ? (
          <Empty icon="lock" title="Увійдіть, щоб підтвердити" text="Підтвердити повернення може лише той, кому передають гроші: увійдіть у свій акаунт." action={<Link to={`/login?next=${encodeURIComponent(`/pay/${token}`)}`} className="btn btn-primary">Увійти</Link>} />
        ) : error ? (
          <Empty icon="alert" title="QR не спрацював" text={`${error}. Попросіть показати QR ще раз.`} action={<Link to="/" className="btn btn-secondary">На головну</Link>} />
        ) : !preview ? (
          <Skeleton height={220} radius={20} />
        ) : (
          <div className="stack-lg">
            <div className="card stack" style={{ alignItems: 'center', textAlign: 'center' }}>
              <div className="avatar" style={{ width: 56, height: 56, borderRadius: 20 }}>
                <Icon name="cash" size={28} />
              </div>
              <p className="muted">{preview.societyTitle}</p>
              <h1>
                {preview.fromNick} передає вам {formatUah(preview.amount)}
              </h1>
              <p className="muted small">Порахуйте гроші й підтвердьте: борг зменшиться на цю суму.</p>
            </div>
            <Button block loading={busy} onClick={confirm}>
              Отримав(ла), підтвердити
            </Button>
            <p className="small muted">Якщо грошей немає чи сума інша, не підтверджуйте: QR гасне за кілька хвилин.</p>
          </div>
        )}
      </Page>
    </>
  )
}
