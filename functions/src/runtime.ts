import { generateId } from '@zbyraika/shared'
import { defineSecret } from 'firebase-functions/params'
import { auth, db } from './admin'
import type { Deps } from './core'

/** Ключ шифрування сторонніх токенів (Secret Manager). */
export const TOKEN_ENC_KEY = defineSecret('TOKEN_ENC_KEY')

/**
 * Вимагати App Check у callable-функціях. За замовчуванням вимкнено, щоб перший деплой
 * не відрізав клієнтів; вмикається значенням ENFORCE_APP_CHECK=true у functions/.env.<project>
 * після перевірки метрик (режим Monitor). Читається змінною середовища, а не Param,
 * бо firebase-functions обчислює enforceAppCheck уже при оголошенні функції.
 */
export const ENFORCE_APP_CHECK = process.env.ENFORCE_APP_CHECK === 'true'

export function defaultDeps(): Deps {
  return {
    db,
    auth,
    now: () => Date.now(),
    id: generateId,
    fetch: globalThis.fetch.bind(globalThis),
    encKey: () => TOKEN_ENC_KEY.value(),
  }
}
