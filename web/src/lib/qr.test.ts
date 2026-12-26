import { describe, expect, it } from 'vitest'
import jsQR from 'jsqr'
import { joinTokenFrom, joinUrl, qrMatrix, qrPath, scanTargetFrom } from './qr'

describe('QR', () => {
  it('малює квадратну матрицю з непорожнім шляхом', () => {
    const { size, path } = qrPath(joinUrl('https://nazbyraimo.web.app', 'AbCdEfGhIjKlMnOpQrStUvWx'))
    expect(size).toBeGreaterThanOrEqual(21)
    expect(size % 4).toBe(1)
    expect(path.startsWith('M')).toBe(true)
    // Кожен сегмент лежить усередині матриці.
    for (const [, x, y, w] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
      expect(Number(x) + Number(w)).toBeLessThanOrEqual(size)
      expect(Number(y)).toBeLessThan(size)
    }
  })

  it('однакові дані дають однакову матрицю, різні - різну', () => {
    expect(qrPath('a'.repeat(30)).path).toBe(qrPath('a'.repeat(30)).path)
    expect(qrPath('a'.repeat(30)).path).not.toBe(qrPath('b'.repeat(30)).path)
  })

  it('токен береться лише з посилання нашого сайту', () => {
    const origin = 'https://nazbyraimo.web.app'
    const token = 'AbCdEfGhIjKlMnOpQrStUvWx'
    expect(joinTokenFrom(`${origin}/join/${token}`, origin)).toBe(token)
    expect(joinTokenFrom(` ${origin}/join/${token}/ `, origin)).toBe(token)
    expect(joinTokenFrom(`https://evil.example/join/${token}`, origin)).toBeNull()
    expect(joinTokenFrom(`${origin}/0abcdefghijkl`, origin)).toBeNull()
    expect(joinTokenFrom(`${origin}/join/short`, origin)).toBeNull()
    expect(joinTokenFrom(`${origin}/join/${token}/extra`, origin)).toBeNull()
    expect(joinTokenFrom('WIFI:S:home;T:WPA;P:secret;;', origin)).toBeNull()
    expect(joinTokenFrom(token, origin)).toBeNull()
  })

  it('згенерований QR розпізнається тією ж бібліотекою, що працює в сканері', () => {
    const text = joinUrl('https://nazbyraimo.web.app', 'AbCdEfGhIjKlMnOpQrStUvWx')
    const matrix = qrMatrix(text)
    const scale = 6
    const margin = 4
    const side = (matrix.length + margin * 2) * scale
    const pixels = new Uint8ClampedArray(side * side * 4).fill(255)
    matrix.forEach((cells, row) =>
      cells.forEach((dark, col) => {
        if (!dark) return
        for (let y = 0; y < scale; y++) {
          for (let x = 0; x < scale; x++) {
            const at = (((row + margin) * scale + y) * side + (col + margin) * scale + x) * 4
            pixels[at] = pixels[at + 1] = pixels[at + 2] = 0
          }
        }
      }),
    )
    expect(jsQR(pixels, side, side)?.data).toBe(text)
  })

  it('сканер розрізняє вступ і повернення боргу, чужі коди ігнорує', () => {
    const origin = 'https://nazbyraimo.web.app'
    const token = 'AbCdEfGhIjKlMnOpQrStUvWx'
    expect(scanTargetFrom(`${origin}/join/${token}`, origin)).toEqual({ kind: 'join', token })
    expect(scanTargetFrom(`${origin}/pay/${token}`, origin)).toEqual({ kind: 'pay', token })
    expect(scanTargetFrom(`https://evil.example/pay/${token}`, origin)).toBeNull()
    expect(scanTargetFrom(`${origin}/pay/short`, origin)).toBeNull()
    expect(scanTargetFrom('hello', origin)).toBeNull()
  })
})
