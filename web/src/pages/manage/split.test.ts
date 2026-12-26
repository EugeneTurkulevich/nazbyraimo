import { describe, expect, it } from 'vitest'
import { REPEAT_PAYMENT_REASON } from '@zbyraika/shared'
import { toAppError } from '../../lib/errors'
import { repeatFunds } from './SplitForm'

describe('repeatFunds', () => {
  it('повертає назви зборів із деталей помилки сервера, які дійшли через AppError', () => {
    const error = toAppError({
      code: 'functions/failed-precondition',
      message: 'У 2 зборах уже є внесок',
      details: { reason: REPEAT_PAYMENT_REASON, repeats: [{ title: 'Кава' }, { title: 'Торт' }] },
    })
    expect(repeatFunds(error)).toEqual(['Кава', 'Торт'])
  })

  it('для інших помилок і для помилок без переліку зборів - null', () => {
    expect(repeatFunds(toAppError({ code: 'functions/invalid-argument', message: 'x' }))).toBeNull()
    expect(repeatFunds({ details: { reason: REPEAT_PAYMENT_REASON } })).toBeNull()
    expect(repeatFunds(null)).toBeNull()
  })
})
