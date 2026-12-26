import { describe, expect, it } from 'vitest'
import { decryptSecret, encryptSecret, tokenFingerprint } from '../src/crypto'

const KEY = Buffer.alloc(32, 1).toString('base64')
const OTHER = Buffer.alloc(32, 2).toString('base64')

describe('шифрування токенів', () => {
  it('розшифровує те, що зашифрував', () => {
    const enc = encryptSecret('uXyz-secret-token', KEY)
    expect(enc.startsWith('v1.')).toBe(true)
    expect(enc).not.toContain('uXyz')
    expect(decryptSecret(enc, KEY)).toBe('uXyz-secret-token')
  })

  it('кожне шифрування дає інший результат (випадковий IV)', () => {
    expect(encryptSecret('a', KEY)).not.toBe(encryptSecret('a', KEY))
  })

  it('чужий ключ або підміна даних відхиляються', () => {
    const enc = encryptSecret('secret', KEY)
    expect(() => decryptSecret(enc, OTHER)).toThrow()
    const parts = enc.split('.')
    parts[3] = Buffer.from('tampered').toString('base64url')
    expect(() => decryptSecret(parts.join('.'), KEY)).toThrow()
    expect(() => decryptSecret('garbage', KEY)).toThrow()
  })

  it('ключ має бути 32 байти', () => {
    expect(() => encryptSecret('x', Buffer.alloc(16).toString('base64'))).toThrow(/32 байти/)
  })

  it('відбиток токена стабільний і не містить токена', () => {
    expect(tokenFingerprint('token')).toBe(tokenFingerprint('token'))
    expect(tokenFingerprint('token')).not.toBe(tokenFingerprint('token2'))
    expect(tokenFingerprint('token')).not.toContain('token')
    expect(tokenFingerprint('token')).toHaveLength(16)
  })
})
