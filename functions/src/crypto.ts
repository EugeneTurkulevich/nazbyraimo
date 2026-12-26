import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

/**
 * Шифрування токенів сторонніх сервісів (monobank, Telegram) перед записом у Firestore.
 * AES-256-GCM; ключ - 32 байти в base64 (секрет TOKEN_ENC_KEY у Secret Manager).
 * Формат: v1.<iv>.<tag>.<ciphertext> (base64url).
 */

function keyBytes(keyBase64: string): Buffer {
  const key = Buffer.from(keyBase64, 'base64')
  if (key.length !== 32) throw new Error('TOKEN_ENC_KEY має бути 32 байти у base64')
  return key
}

export function encryptSecret(plain: string, keyBase64: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyBytes(keyBase64), iv)
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.')
}

export function decryptSecret(encrypted: string, keyBase64: string): string {
  const [version, iv, tag, ciphertext] = encrypted.split('.')
  if (version !== 'v1' || !iv || !tag || !ciphertext) throw new Error('Невідомий формат зашифрованого значення')
  const decipher = createDecipheriv('aes-256-gcm', keyBytes(keyBase64), Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8')
}

/** Відбиток токена для групування джерел за одним токеном (не відновлюється). */
export function tokenFingerprint(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16)
}
