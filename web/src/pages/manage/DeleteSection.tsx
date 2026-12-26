import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { SERIOUS_HINT, type FundraiserDoc } from '@zbyraika/shared'
import { api, type DeletionPreview } from '../../api'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { Banner, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { TextField } from '../../ui/Inputs'

/**
 * Видалення збору. Рівень (порожній / з пробними даними / серйозний) визначає сервер за вмістом збору:
 * порожній видаляється одразу, пробний - в кошик з підтвердженням назви, серйозний - лише через адміністратора.
 */
export function DeleteSection({ f }: { f: FundraiserDoc }) {
  const toast = useToast()
  const navigate = useNavigate()
  const [preview, setPreview] = useState<DeletionPreview | null>(null)
  const [failed, setFailed] = useState(false)
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    api
      .fundraiserDeletePreview({ fid: f.id })
      .then((result) => !cancelled && setPreview(result))
      .catch(() => !cancelled && setFailed(true))
    return () => {
      cancelled = true
    }
  }, [f.id, f.totals.paymentsCount, f.totals.expensesCount])

  const remove = () => {
    setBusy(true)
    api
      .fundraiserDelete({ fid: f.id, ...(preview?.level === 'trial' ? { confirmTitle: title } : {}) })
      .then(() => {
        toast.show(preview?.level === 'empty' ? 'Збір видалено' : 'Збір перенесено в кошик')
        navigate('/', { replace: true })
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <section className="card stack-lg" aria-labelledby="delete-title">
      <div className="row">
        <div className="avatar" style={{ width: 36, height: 36, borderRadius: 12, background: 'var(--danger-soft)', color: 'var(--danger)' }}>
          <Icon name="trash" size={20} />
        </div>
        <h2 id="delete-title">Видалення збору</h2>
      </div>

      {failed ? (
        <p className="muted small">Не вдалося перевірити, чи можна видалити збір. Спробуйте пізніше.</p>
      ) : !preview ? (
        <Skeleton height={72} radius={16} />
      ) : (
        <>
          {preview.blockers.length > 0 && (
            <Banner tone="warning" icon="alert">
              <div className="stack" style={{ gap: 6 }}>
                {preview.blockers.map((text) => (
                  <span key={text}>{text}</span>
                ))}
              </div>
            </Banner>
          )}

          {preview.level === 'empty' && (
            <>
              <p className="muted">
                Збір порожній: у ньому немає внесків, витрат, учасників і банок. Він зникне одразу, а остаточно його буде стерто через {preview.retentionDays} днів; до того його можна відновити з кошика на головній.
              </p>
              <ConfirmButton block label="Видалити збір" confirmLabel="Точно? Натисніть ще раз" loading={busy} disabled={!preview.canDelete} onConfirm={remove} />
            </>
          )}

          {preview.level === 'trial' && (
            <>
              <p className="muted">
                У зборі є пробні дані (внески чи витрати). Він піде в кошик на {preview.retentionDays} днів: публічна сторінка зникне, банки відключаться, збір пропаде з колекцій. До кінця цього строку його можна відновити з кошика на головній (банки доведеться підключити знову). Потім його буде стерто остаточно разом із чеками.
              </p>
              <TextField label="Щоб підтвердити, впишіть назву збору" placeholder={f.title} value={title} onChange={(event) => setTitle(event.target.value)} autoCapitalize="off" autoCorrect="off" />
              <Button block variant="danger" loading={busy} disabled={!preview.canDelete || title.trim() !== f.title.trim()} onClick={remove}>
                Перенести в кошик
              </Button>
            </>
          )}

          {preview.level === 'serious' && (
            <Banner tone="info" icon="shield">
              <div className="stack" style={{ gap: 6 }}>
                <strong>Серйозний збір: {preview.reasons.join(', ')}</strong>
                <span>{SERIOUS_HINT}</span>
              </div>
            </Banner>
          )}
        </>
      )}
    </section>
  )
}
