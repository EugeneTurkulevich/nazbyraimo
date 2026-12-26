import { useState } from 'react'
import { Link } from 'react-router'
import { daysUntilPurge, type FundraiserDoc } from '@zbyraika/shared'
import { api } from '../../api'
import { formatDate, plural } from '../../lib/format'
import { useNow } from '../../lib/useNow'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { Banner } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { Page, TopBar } from '../../ui/Layout'

const BY_TEXT = {
  owner: 'Видалено вами',
  admin: 'Видалено адміністратором додатку',
  auto: 'Порожній збір без активності: переміщено автоматично',
} as const

function purgeText(f: FundraiserDoc, now: number): string {
  if (!f.deletion) return ''
  const days = Math.max(0, daysUntilPurge(f.deletion, now))
  return `Остаточно буде стерто ${formatDate(f.deletion.purgeAt)} (через ${days} ${plural(days, ['день', 'дні', 'днів'])})`
}

/** Відновити збір з кошика. Для видалених адміністратором кнопки немає: відновлює лише він. */
export function RestoreButton({ f, onDone, size = 'md', block = false }: { f: FundraiserDoc; onDone?: () => void; size?: 'sm' | 'md'; block?: boolean }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  if (f.deletion?.by === 'admin') return null
  return (
    <Button
      size={size}
      block={block}
      loading={busy}
      onClick={() => {
        setBusy(true)
        api
          .fundraiserRestore({ fid: f.id })
          .then(() => {
            toast.show('Збір відновлено. Банки monobank підключіть знову', 'success')
            onDone?.()
          })
          .catch(toast.error)
          .finally(() => setBusy(false))
      }}
    >
      <Icon name="check" size={18} /> Відновити
    </Button>
  )
}

/** Екран збору, що лежить у кошику: лише інформація про строк і відновлення. */
export function TrashedFundraiser({ f }: { f: FundraiserDoc }) {
  const now = useNow()
  const deletion = f.deletion
  return (
    <>
      <TopBar back="/" title={f.title} />
      <Page nav={false}>
        <div className="stack-lg">
          <Banner tone="warning" icon="trash">
            <div className="stack" style={{ gap: 6 }}>
              <strong>Збір у кошику</strong>
              <span>{deletion ? BY_TEXT[deletion.by] : 'Видалено'}. Публічної сторінки немає, зміни неможливі.</span>
              <span>{purgeText(f, now)}</span>
              {deletion?.reason && <span>Причина: {deletion.reason}</span>}
            </div>
          </Banner>
          {deletion?.by === 'admin' ? (
            <p className="muted small">Відновити такий збір може лише адміністратор додатку.</p>
          ) : (
            <RestoreButton f={f} block />
          )}
          <Link to="/" className="btn btn-secondary btn-block">
            На головну
          </Link>
        </div>
      </Page>
    </>
  )
}

/** Кошик на головній: збори, що чекають на остаточне стирання. */
export function TrashList({ funds, onChanged }: { funds: FundraiserDoc[]; onChanged: () => void }) {
  const now = useNow()
  if (funds.length === 0) return null
  return (
    <section className="stack" aria-labelledby="trash-title">
      <h2 id="trash-title">Кошик</h2>
      <p className="muted small">Видалені збори лежать тут до остаточного стирання разом із чеками. До того їх можна відновити.</p>
      <div className="card card-flush list">
        {funds.map((f) => (
          <div key={f.id} className="list-row" style={{ gap: 8 }}>
            <Link to={`/${f.id}/manage`} className="grow" style={{ color: 'inherit', minWidth: 0 }}>
              <div className="truncate" style={{ fontWeight: 650 }}>{f.title}</div>
              <div className="small muted">{purgeText(f, now)}</div>
              {f.deletion?.by === 'admin' && <div className="small muted">Видалено адміністратором: відновити може лише він</div>}
            </Link>
            <RestoreButton f={f} size="sm" onDone={onChanged} />
          </div>
        ))}
      </div>
    </section>
  )
}
