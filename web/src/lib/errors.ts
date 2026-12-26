/** Помилка з текстом, придатним для показу користувачу. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly code: string = 'unknown',
    /** Структуровані деталі від сервера (наприклад, `reason` для підтвердження повторного внеску). */
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'AppError'
  }
}

const FALLBACK: Record<string, string> = {
  unauthenticated: 'Потрібен вхід в акаунт',
  'permission-denied': 'Недостатньо прав для цієї дії',
  unavailable: 'Немає звʼязку із сервером. Спробуйте ще раз',
  'deadline-exceeded': 'Сервер відповідає надто довго. Спробуйте ще раз',
  internal: 'Щось пішло не так. Спробуйте ще раз',
  'resource-exhausted': 'Забагато спроб. Спробуйте пізніше',
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error
  const e = error as { code?: string; message?: string; details?: unknown }
  const code = (e.code ?? 'unknown').replace('functions/', '')
  // Серверні повідомлення вже українською; для технічних кодів беремо запасний текст.
  const useServerMessage = ['invalid-argument', 'failed-precondition', 'not-found', 'permission-denied', 'resource-exhausted', 'aborted'].includes(code)
  const message = (useServerMessage && e.message) || FALLBACK[code] || e.message || 'Невідома помилка'
  return new AppError(message, code, e.details)
}
