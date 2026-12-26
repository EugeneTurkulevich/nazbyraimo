import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import type { SocietyPreview } from '@zbyraika/shared'
import { api } from '../../api'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { Empty, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { TextField } from '../../ui/Inputs'
import { Page, TopBar } from '../../ui/Layout'

/**
 * `/join/<токен>`: відкриття запрошення (QR камерою чи посиланням). Анонімному відвідувачу нічого про товариство
 * не показується: спершу вхід чи реєстрація, з поверненням на цю сторінку. Участь людина підтверджує сама.
 */
export function JoinPage() {
  const { token = '' } = useParams()
  const { user, ready } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [preview, setPreview] = useState<SocietyPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [claim, setClaim] = useState<string | null>(null)
  const [nick, setNick] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!ready || !user) return
    let cancelled = false
    setPreview(null)
    setError(null)
    api
      .societyJoinPreview({ token })
      .then((result) => {
        if (cancelled) return
        if (result.sid) {
          navigate(`/${result.sid}`, { replace: true })
          return
        }
        setPreview(result)
        setNick(result.slot?.nick ?? result.suggestedNick)
      })
      .catch((e: Error) => !cancelled && setError(e.message))
    return () => {
      cancelled = true
    }
  }, [ready, user, token, navigate])

  const join = () => {
    setBusy(true)
    api
      .societyJoin({ token, nick: nick.trim(), claimKey: claim })
      .then((result) => {
        toast.show('Ви в товаристві', 'success')
        navigate(`/${result.sid}`, { replace: true })
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  const pick = (key: string | null) => {
    setClaim(key)
    const slot = preview?.pending.find((p) => p.key === key)
    setNick(slot ? slot.nick : (preview?.suggestedNick ?? ''))
  }

  return (
    <>
      <TopBar back="/" title="Запрошення" />
      <Page nav={false}>
        {!ready ? (
          <Skeleton height={220} radius={20} />
        ) : !user ? (
          <Empty
            icon="users"
            title="Увійдіть, щоб приєднатися"
            text="Вас запросили в товариство. Увійдіть або створіть акаунт: після цього ви повернетесь на цю сторінку й підтвердите участь."
            action={<Link to={`/login?next=${encodeURIComponent(`/join/${token}`)}`} className="btn btn-primary">Увійти або зареєструватися</Link>}
          />
        ) : error ? (
          <Empty icon="alert" title="Запрошення не спрацювало" text={`${error}. Попросіть показати QR ще раз: він дійсний лише кілька хвилин.`} action={<Link to="/" className="btn btn-secondary">На головну</Link>} />
        ) : !preview ? (
          <Skeleton height={220} radius={20} />
        ) : (
          <div className="stack-lg">
            <div className="card stack" style={{ alignItems: 'center', textAlign: 'center' }}>
              <div className="avatar" style={{ width: 56, height: 56, borderRadius: 20 }}>
                <Icon name="users" size={28} />
              </div>
              <h1>{preview.title}</h1>
              <p className="muted">{preview.fromNick ? `${preview.fromNick} запрошує вас до товариства.` : 'Вас запрошують до товариства.'}</p>
            </div>

            {preview.slot ? (
              <p className="muted">Ви запрошені як «{preview.slot.nick}». Нік можна змінити.</p>
            ) : preview.pending.length > 0 ? (
              <div className="stack" role="radiogroup" aria-label="Хто ви">
                <span className="label">Хто ви в цьому товаристві?</span>
                {preview.pending.map((slot) => (
                  <button key={slot.key} type="button" role="radio" aria-checked={claim === slot.key} className="card row-between" onClick={() => pick(slot.key)} style={{ textAlign: 'left', borderColor: claim === slot.key ? 'var(--primary)' : undefined }}>
                    <span>Це я: {slot.nick}</span>
                    {claim === slot.key && <Icon name="check" />}
                  </button>
                ))}
                <button type="button" role="radio" aria-checked={claim === null} className="card row-between" onClick={() => pick(null)} style={{ textAlign: 'left', borderColor: claim === null ? 'var(--primary)' : undefined }}>
                  <span>Я новий(а) учасник(ця)</span>
                  {claim === null && <Icon name="check" />}
                </button>
              </div>
            ) : null}

            <TextField label="Ваш нік у товаристві" value={nick} onChange={(event) => setNick(event.target.value)} maxLength={40} hint="Його бачитимуть інші учасники" />
            <Button block loading={busy} disabled={nick.trim() === ''} onClick={join}>
              Підтвердити участь
            </Button>
            <p className="small muted">Склад товариства бачать лише його учасники. З товариства можна вийти будь-коли.</p>
          </div>
        )}
      </Page>
    </>
  )
}
