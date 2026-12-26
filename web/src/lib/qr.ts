import qrcode from 'qrcode-generator'

/** Матриця QR: true - темна клітинка. */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const size = qr.getModuleCount()
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, col) => qr.isDark(row, col)))
}

/** Квадрати QR для малювання одним `<path>`: підряд темні клітинки рядка зливаються в один прямокутник. */
export function qrPath(text: string): { size: number; path: string } {
  const matrix = qrMatrix(text)
  const size = matrix.length
  let path = ''
  matrix.forEach((cells, row) => {
    let col = 0
    while (col < size) {
      if (!cells[col]) {
        col++
        continue
      }
      const start = col
      while (col < size && cells[col]) col++
      path += `M${start} ${row}h${col - start}v1h-${col - start}z`
    }
  })
  return { size, path }
}

/** Адреса запрошення, яку кодує QR. */
export const joinUrl = (origin: string, token: string): string => `${origin}/join/${token}`

/**
 * Токен із відсканованого тексту: приймаємо лише посилання `…/join/<токен>` нашого сайту (або того ж початку
 * шляху без домену). Чужі QR (сайти, Wi-Fi, контакти) ігноруються, застосунок за ними не переходить.
 */
export function joinTokenFrom(text: string, origin: string): string | null {
  const value = text.trim()
  let path: string
  try {
    const url = new URL(value)
    if (url.origin !== origin) return null
    path = url.pathname
  } catch {
    return null
  }
  const match = /^\/join\/([A-Za-z0-9_-]{10,80})\/?$/.exec(path)
  return match?.[1] ?? null
}

/** Що відкриває відсканований QR застосунку: вступ у товариство чи підтвердження повернення боргу. */
export function scanTargetFrom(text: string, origin: string): { kind: 'join' | 'pay'; token: string } | null {
  const join = joinTokenFrom(text, origin)
  if (join) return { kind: 'join', token: join }
  let path: string
  try {
    const url = new URL(text.trim())
    if (url.origin !== origin) return null
    path = url.pathname
  } catch {
    return null
  }
  const match = /^\/pay\/([A-Za-z0-9_-]{10,80})\/?$/.exec(path)
  return match?.[1] ? { kind: 'pay', token: match[1] } : null
}
