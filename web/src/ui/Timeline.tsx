import { motion, useReducedMotion } from 'motion/react'
import { useId, useMemo, useState } from 'react'
import { formatUah } from '@zbyraika/shared'
import { formatDayKey } from '../lib/format'

interface Point {
  d: string
  c: number
}

interface TimelineProps {
  points: Point[]
  /** Цільова сума (копійки): малюється пунктирною лінією, якщо вкладається в шкалу. */
  target?: number | null
}

const W = 320
const H = 168
const PAD = { top: 14, right: 12, bottom: 26, left: 12 }

/** Монотонна кубічна інтерполяція (Фріч-Карлсон): крива не «перестрибує» значень. */
function monotonePath(xs: number[], ys: number[]): string {
  const n = xs.length
  if (n === 0) return ''
  if (n === 1) return `M${xs[0]},${ys[0]}`
  const dx: number[] = []
  const m: number[] = []
  for (let i = 0; i < n - 1; i++) {
    dx.push(xs[i + 1]! - xs[i]!)
    m.push((ys[i + 1]! - ys[i]!) / (dx[i] || 1))
  }
  const t: number[] = [m[0]!]
  for (let i = 1; i < n - 1; i++) {
    t.push(m[i - 1]! * m[i]! <= 0 ? 0 : (m[i - 1]! + m[i]!) / 2)
  }
  t.push(m[n - 2]!)
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0
      t[i + 1] = 0
      continue
    }
    const a = t[i]! / m[i]!
    const b = t[i + 1]! / m[i]!
    const s = a * a + b * b
    if (s > 9) {
      const k = 3 / Math.sqrt(s)
      t[i] = k * a * m[i]!
      t[i + 1] = k * b * m[i]!
    }
  }
  let d = `M${xs[0]},${ys[0]}`
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i]! / 3
    d += ` C${xs[i]! + h},${ys[i]! + t[i]! * h} ${xs[i + 1]! - h},${ys[i + 1]! - t[i + 1]! * h} ${xs[i + 1]},${ys[i + 1]}`
  }
  return d
}

/** Графік накопичення від початку збору до сьогодні. Лінія промальовується, дотик показує значення. */
export function Timeline({ points, target }: TimelineProps) {
  const reduce = useReducedMotion()
  const gradientId = useId()
  const [active, setActive] = useState<number | null>(null)

  const geometry = useMemo(() => {
    if (points.length === 0) return null
    const times = points.map((p) => Date.parse(`${p.d}T12:00:00Z`))
    const t0 = times[0]!
    const t1 = times.at(-1)!
    const maxValue = Math.max(...points.map((p) => p.c), target && target > 0 ? target : 0, 1)
    const innerW = W - PAD.left - PAD.right
    const innerH = H - PAD.top - PAD.bottom
    const xs = times.map((t) => (t1 === t0 ? PAD.left + innerW / 2 : PAD.left + ((t - t0) / (t1 - t0)) * innerW))
    const ys = points.map((p) => PAD.top + innerH - (Math.max(0, p.c) / maxValue) * innerH)
    const baseY = PAD.top + innerH
    const line = monotonePath(xs, ys)
    const area = `${line} L${xs.at(-1)},${baseY} L${xs[0]},${baseY} Z`
    const targetY = target && target > 0 ? PAD.top + innerH - (target / maxValue) * innerH : null
    return { xs, ys, line, area, baseY, targetY }
  }, [points, target])

  if (!geometry) return null
  const { xs, ys, line, area, baseY, targetY } = geometry
  const shown = active ?? points.length - 1
  const shownPoint = points[shown]!

  const onMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = ((event.clientX - rect.left) / rect.width) * W
    let best = 0
    let distance = Infinity
    xs.forEach((px, i) => {
      const dist = Math.abs(px - x)
      if (dist < distance) {
        distance = dist
        best = i
      }
    })
    setActive(best)
  }

  return (
    <div>
      <div className="row-between" style={{ marginBottom: 6 }}>
        <span className="small muted">{formatDayKey(shownPoint.d)}</span>
        <strong className="num">{formatUah(shownPoint.c)}</strong>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-label="Динаміка збору за датами"
        style={{ display: 'block', touchAction: 'pan-y', overflow: 'visible' }}
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setActive(null)}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.32" />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={PAD.left} x2={W - PAD.right} y1={PAD.top + (baseY - PAD.top) * f} y2={PAD.top + (baseY - PAD.top) * f} stroke="var(--border)" strokeWidth="1" />
        ))}
        <line x1={PAD.left} x2={W - PAD.right} y1={baseY} y2={baseY} stroke="var(--border)" strokeWidth="1.5" />
        {targetY !== null && (
          <g>
            <line x1={PAD.left} x2={W - PAD.right} y1={targetY} y2={targetY} stroke="var(--success)" strokeWidth="1.5" strokeDasharray="5 5" />
            <text x={W - PAD.right} y={targetY - 5} textAnchor="end" fontSize="10" fontWeight="700" fill="var(--success)">
              ціль
            </text>
          </g>
        )}
        {points.length > 1 && (
          <motion.path d={area} fill={`url(#${gradientId})`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: reduce ? 0 : 0.5, duration: 0.8 }} />
        )}
        <motion.path
          d={line}
          fill="none"
          stroke="var(--primary)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={reduce ? false : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 1.3, ease: [0.22, 1, 0.36, 1] }}
        />
        {active !== null && <line x1={xs[active]} x2={xs[active]} y1={PAD.top} y2={baseY} stroke="var(--primary)" strokeOpacity="0.35" strokeWidth="1.5" />}
        <motion.circle
          cx={xs[shown]}
          cy={ys[shown]}
          r={5.5}
          fill="var(--surface)"
          stroke="var(--primary)"
          strokeWidth="3"
          initial={reduce ? false : { scale: 0 }}
          animate={{ scale: 1 }}
          transition={{ delay: reduce ? 0 : 1.1, type: 'spring', stiffness: 400, damping: 18 }}
          style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
        />
        <text x={PAD.left} y={H - 6} fontSize="10.5" fill="var(--text-3)">
          {formatDayKey(points[0]!.d)}
        </text>
        {points.length > 1 && (
          <text x={W - PAD.right} y={H - 6} textAnchor="end" fontSize="10.5" fill="var(--text-3)">
            {formatDayKey(points.at(-1)!.d)}
          </text>
        )}
      </svg>
    </div>
  )
}
