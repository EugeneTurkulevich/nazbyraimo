import { describe, expect, it } from 'vitest'
import { REPEAT_PAYMENT_REASON } from '@zbyraika/shared'
import { AppError, toAppError } from './errors'

describe('toAppError', () => {
  it('зберігає структуровані деталі сервера (інакше підтвердження повторного внеску не зʼявиться)', () => {
    const error = toAppError({
      code: 'functions/failed-precondition',
      message: 'Від «Петро» уже є внесок',
      details: { reason: REPEAT_PAYMENT_REASON, scope: 'period', participantName: 'Петро' },
    })
    expect(error).toBeInstanceOf(AppError)
    expect(error.code).toBe('failed-precondition')
    expect(error.message).toBe('Від «Петро» уже є внесок')
    expect(error.details).toEqual({ reason: REPEAT_PAYMENT_REASON, scope: 'period', participantName: 'Петро' })
  })

  it('технічні помилки отримують зрозумілий запасний текст, без деталей', () => {
    const error = toAppError({ code: 'functions/unavailable', message: 'fetch failed' })
    expect(error.message).toBe('Немає звʼязку із сервером. Спробуйте ще раз')
    expect(error.details).toBeUndefined()
  })

  it('уже підготовлену помилку не перетворює повторно', () => {
    const original = new AppError('x', 'cancelled', { a: 1 })
    expect(toAppError(original)).toBe(original)
  })
})
