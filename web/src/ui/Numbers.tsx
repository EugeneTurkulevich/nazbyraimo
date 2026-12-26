import { animate, motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef } from 'react'
import { formatUah } from '@zbyraika/shared'

interface AnimatedNumberProps {
  value: number
  /** Звідки починається анімація при першому показі (за замовчуванням 0). */
  from?: number
  format?: (n: number) => string
  duration?: number
  className?: string
}

const defaultFormat = (n: number) => String(Math.round(n))

/**
 * Лічильник, що плавно «докручується» до значення: при першому показі від `from`,
 * при зміні - від попереднього значення. Для prefers-reduced-motion показує значення одразу.
 */
export function AnimatedNumber({ value, from = 0, format = defaultFormat, duration = 1.15, className }: AnimatedNumberProps) {
  const reduce = useReducedMotion()
  const node = useRef<HTMLSpanElement>(null)
  const previous = useRef<number | null>(null)
  const formatRef = useRef(format)
  formatRef.current = format

  useEffect(() => {
    const el = node.current
    if (!el) return
    const first = previous.current === null
    const start = previous.current ?? from
    previous.current = value
    if (reduce || start === value) {
      el.textContent = formatRef.current(value)
      return
    }
    const controls = animate(start, value, {
      duration: first ? duration : Math.min(duration, 0.8),
      ease: [0.22, 1, 0.36, 1],
      onUpdate: (latest) => {
        el.textContent = formatRef.current(latest)
      },
      onComplete: () => {
        el.textContent = formatRef.current(value)
      },
    })
    return () => controls.stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, reduce])

  return (
    <span ref={node} className={`num ${className ?? ''}`}>
      {format(reduce ? value : (previous.current ?? from))}
    </span>
  )
}

/** Сума в копійках → «1 234,50 ₴» з анімацією. */
export function AnimatedMoney({ value, from, duration, className }: { value: number; from?: number; duration?: number; className?: string }) {
  return <AnimatedNumber value={value} from={from} duration={duration} className={className} format={(n) => formatUah(Math.round(n))} />
}

export function AnimatedPercent({ value, className }: { value: number; className?: string }) {
  return <AnimatedNumber value={value} className={className} format={(n) => `${Math.round(n)}%`} />
}

interface ProgressBarProps {
  /** 0..100 */
  percent: number
  onSurface?: boolean
  label?: string
}

export function ProgressBar({ percent, onSurface, label }: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, percent))
  return (
    <div className={`progress-track ${onSurface ? 'on-surface' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(clamped)} aria-label={label}>
      <motion.div
        className="progress-fill"
        initial={{ width: 0 }}
        animate={{ width: `${clamped}%` }}
        transition={{ type: 'spring', stiffness: 70, damping: 18, mass: 1.1, delay: 0.1 }}
      />
    </div>
  )
}
