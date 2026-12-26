import { motion } from 'motion/react'
import { Link } from 'react-router'
import { formatUah, percentOf, type FundraiserStatus } from '@zbyraika/shared'
import { gradientFor } from '../lib/format'
import { STATUS_LABELS } from '../i18n/uk'
import { Chip } from './Feedback'
import { ProgressBar } from './Numbers'

interface FundraiserCardProps {
  to: string
  /** Зовнішнє посилання (віджет для вбудовування): відкривається в новому вікні замість переходу всередині застосунку. */
  external?: boolean
  title: string
  status: FundraiserStatus
  /** null - сума прихована. */
  collected: number | null
  target: number | null
  subtitle?: string
  coverUrl?: string | null
  badge?: number
}

/** Картка збору для списків: обкладинка-мініатюра, прогрес, статус. */
export function FundraiserCard({ to, external, title, status, collected, target, subtitle, coverUrl, badge }: FundraiserCardProps) {
  const percent = collected !== null ? percentOf(collected, target) : null
  const linkStyle = { display: 'flex', gap: 14, color: 'inherit', alignItems: 'stretch' } as const
  const content = (
    <>
        <div
          aria-hidden="true"
          style={{
            width: 64,
            flex: 'none',
            borderRadius: 16,
            background: coverUrl ? `center / cover url("${coverUrl}"), ${gradientFor(title)}` : gradientFor(title),
          }}
        />
        <div className="grow stack" style={{ gap: 8 }}>
          <div className="row-between">
            <h3 className="truncate">{title || 'Без назви'}</h3>
            {badge ? <span className="badge" aria-label={`${badge} нерозібраних`}>{badge}</span> : null}
          </div>
          {collected !== null ? (
            <>
              <div className="row-between">
                <strong className="num">{formatUah(collected)}</strong>
                <span className="small muted num">{target !== null ? `з ${formatUah(target)}` : 'без цілі'}</span>
              </div>
              {percent !== null && <ProgressBar percent={percent} onSurface label={`${title}: ${Math.round(percent)}%`} />}
            </>
          ) : (
            <span className="small muted">Сума прихована організатором</span>
          )}
          <div className="row" style={{ gap: 6 }}>
            {status !== 'active' && <Chip tone={status === 'completed' ? 'success' : 'danger'}>{STATUS_LABELS[status]}</Chip>}
            {subtitle && <span className="small faint truncate">{subtitle}</span>}
          </div>
        </div>
    </>
  )
  return (
    <motion.div whileTap={{ scale: 0.985 }} transition={{ type: 'spring', stiffness: 500, damping: 30 }}>
      {external ? (
        <a href={to} target="_blank" rel="noopener noreferrer" className="card" style={linkStyle}>
          {content}
        </a>
      ) : (
        <Link to={to} className="card" style={linkStyle}>
          {content}
        </Link>
      )}
    </motion.div>
  )
}