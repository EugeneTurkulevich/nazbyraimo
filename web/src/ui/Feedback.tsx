import { motion } from 'motion/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { gradientFor } from '../lib/format'
import { Icon, type IconName } from './Icon'

export function Skeleton({ height = 16, width = '100%', radius, style }: { height?: number; width?: number | string; radius?: number; style?: CSSProperties }) {
  return <div className="skeleton" style={{ height, width, borderRadius: radius, ...style }} aria-hidden="true" />
}

export function PageSkeleton() {
  return (
    <div className="stack-lg" aria-busy="true" aria-label="Завантаження">
      <Skeleton height={170} radius={20} />
      <Skeleton height={150} radius={20} />
      <Skeleton height={90} radius={20} />
    </div>
  )
}

interface EmptyProps {
  icon?: IconName
  title: string
  text?: string
  action?: ReactNode
}

export function Empty({ icon = 'sparkles', title, text, action }: EmptyProps) {
  return (
    <motion.div className="empty" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.3 }}>
      <div className="empty-icon">
        <Icon name={icon} size={30} />
      </div>
      <h3 style={{ color: 'var(--text)' }}>{title}</h3>
      {text && <p style={{ maxWidth: 320 }}>{text}</p>}
      {action}
    </motion.div>
  )
}

export function Banner({ children, tone = 'warning', icon }: { children: ReactNode; tone?: 'warning' | 'info' | 'danger'; icon?: IconName }) {
  return (
    <div className={`banner ${tone === 'warning' ? '' : tone}`} role={tone === 'danger' ? 'alert' : undefined}>
      <Icon name={icon ?? (tone === 'info' ? 'info' : 'alert')} />
      <div>{children}</div>
    </div>
  )
}

/** Обкладинка за зовнішнім посиланням; якщо фото немає чи воно не завантажилось - градієнт за назвою. */
export function Cover({ url, title, children }: { url: string | null; title: string; children?: ReactNode }) {
  const [broken, setBroken] = useState(false)
  const hasImage = url && !broken
  return (
    <div className="cover" style={hasImage ? undefined : { background: gradientFor(title || 'zbyraika') }}>
      {hasImage && <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />}
      <div className="cover-shade" />
      {children}
    </div>
  )
}

export function Spinner() {
  return <span className="spinner" role="status" aria-label="Завантаження" />
}

export function Chip({ children, tone = 'neutral', icon }: { children: ReactNode; tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'; icon?: IconName }) {
  return (
    <span className={`chip ${tone === 'neutral' ? '' : `chip-${tone}`}`}>
      {icon && <Icon name={icon} size={14} />}
      {children}
    </span>
  )
}
