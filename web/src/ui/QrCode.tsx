import { useMemo } from 'react'
import { qrPath } from '../lib/qr'

/** QR-код з тексту. Завжди чорне на білому з полем навколо, незалежно від теми: так його читає будь-яка камера. */
export function QrCode({ text, label, maxWidth = 280 }: { text: string; label: string; maxWidth?: number }) {
  const { size, path } = useMemo(() => qrPath(text), [text])
  const margin = 3
  const full = size + margin * 2
  return (
    <svg viewBox={`${-margin} ${-margin} ${full} ${full}`} role="img" aria-label={label} shapeRendering="crispEdges" style={{ width: '100%', maxWidth, aspectRatio: '1', borderRadius: 16, display: 'block' }}>
      <rect x={-margin} y={-margin} width={full} height={full} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}
