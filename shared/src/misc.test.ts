import { describe, expect, it } from 'vitest'
import { findUnknownPlaceholders, renderTemplate, telegramVars } from './telegram'
import { audienceItems, freeFormKey, matchAudienceKey, mergePeopleIntoAudience, normalizeAudience, resolveParticipant } from './audience'
import { formatUah, parseUah, percentOf } from './money'
import { jarLink } from './jars'
import { collectionUpdateSchema, expenseInputSchema, fundraiserCreateSchema, paymentInputSchema, peopleListSaveSchema, telegramSchema } from './schemas'
import { makeFundraiser } from './fixtures'
import { emptyTotals } from './totals'

describe('шаблон Telegram', () => {
  it('знаходить невідомі підстановки (наприклад, імена)', () => {
    expect(findUnknownPlaceholders('Внесок {amount} від {name}')).toEqual(['name'])
    expect(findUnknownPlaceholders('{amount} {target} {collected} {percent} {remaining} {title}')).toEqual([])
  })

  it('підставляє значення і лишає невідомі як є', () => {
    expect(renderTemplate('+{amount} / {x}', { amount: '10 ₴' })).toBe('+10 ₴ / {x}')
  })

  it('значення містять суму, ціль, зібране, відсоток', () => {
    const f = makeFundraiser({ totals: { ...emptyTotals(), collected: 25_000 }, target: { amount: 100_000, mode: 'fixed', onReach: 'continue' } })
    const vars = telegramVars(f, 5_000)
    expect(vars.percent).toBe('25%')
    expect(vars.amount).toContain('50')
    expect(vars.remaining).toContain('750')
  })

  it('без цілі: «без цілі» і прочерки', () => {
    const f = makeFundraiser({ target: { amount: null, mode: 'fixed', onReach: 'continue' } })
    const vars = telegramVars(f, 100)
    expect(vars.target).toBe('без цілі')
    expect(vars.percent).toBe('-')
  })
})

describe('аудиторія', () => {
  it('діапазон 1..120 дає 120 позицій', () => {
    const items = audienceItems({ label: 'квартира', kind: 'range', min: 1, max: 120 })
    expect(items).toHaveLength(120)
    expect(items[0]).toEqual({ key: '1', name: 'квартира 1' })
  })

  it('resolveParticipant: словник вимагає валідний ключ', () => {
    const a = { label: 'квартира', kind: 'range', min: 1, max: 120 } as const
    expect(resolveParticipant(a, { key: '15' })).toEqual({ key: '15', name: 'квартира 15' })
    expect(resolveParticipant(a, { key: '121' })).toBeNull()
    expect(resolveParticipant(a, { key: 'abc' })).toBeNull()
    expect(resolveParticipant(a, {})).toBeNull()
  })

  it('без словника ключ будується з імені, безпечний для мапи Firestore', () => {
    const p = resolveParticipant(null, { name: '  Іван  Петренко ' })
    expect(p).toEqual({ key: 'f:іван петренко', name: 'Іван Петренко' })
    expect(freeFormKey('a.b/c')).toBe('f:a_b_c')
    expect(resolveParticipant(null, { name: '   ' })).toBeNull()
  })

  it('normalizeAudience зберігає наявні ключі і видає нові унікальні', () => {
    const result = normalizeAudience({
      label: 'відділ',
      kind: 'list',
      items: [{ key: 'i1', name: 'Бухгалтерія' }, { key: 'i1', name: 'Дубль' }, { key: '', name: 'ІТ' }],
    })
    expect(result?.kind === 'list' && result.items.map((i) => i.key)).toEqual(['i1', 'i2', 'i3'])
  })
})

describe('гроші', () => {
  it('форматує і розбирає гривні', () => {
    expect(formatUah(123_456).replace(/\s/g, ' ')).toContain('1 234,56')
    expect(parseUah('1 234,56')).toBe(123_456)
    expect(parseUah('10')).toBe(1000)
    expect(parseUah('abc')).toBeNull()
    expect(parseUah('1.234')).toBeNull()
  })

  it('percentOf обмежує 0..100 і не ділить на нуль', () => {
    expect(percentOf(50, 200)).toBe(25)
    expect(percentOf(500, 200)).toBe(100)
    expect(percentOf(1, null)).toBeNull()
    expect(percentOf(1, 0)).toBeNull()
  })
})

describe('схеми входу', () => {
  it('збір: дедлайн має бути пізніше старту, обкладинка лише https', () => {
    const base = { title: 'Збір', target: { amount: 100_00, mode: 'fixed', onReach: 'autoclose' } }
    expect(fundraiserCreateSchema.safeParse(base).success).toBe(true)
    expect(fundraiserCreateSchema.safeParse({ ...base, startsAt: 100, deadlineAt: 50 }).success).toBe(false)
    const cover = (amount: number | null) => ({ ...base, target: { amount, mode: 'cover_expenses', onReach: 'continue' } })
    expect(fundraiserCreateSchema.safeParse(cover(null)).success).toBe(true)
    expect(fundraiserCreateSchema.safeParse(cover(1000)).success).toBe(false)
    expect(fundraiserCreateSchema.safeParse({ ...cover(null), target: { amount: null, mode: 'cover_reserve', onReach: 'continue' } }).success).toBe(true)
    expect(fundraiserCreateSchema.safeParse({ ...cover(null), target: { amount: 5000, mode: 'cover_reserve', onReach: 'continue' } }).success).toBe(false)

    const plan = { description: 'Шини', amount: { min: 1000, max: 2000 }, window: { from: 100, to: 200 } }
    const withPlans = (plans: unknown[]) => fundraiserCreateSchema.safeParse({ ...base, plans })
    expect(withPlans([plan]).success).toBe(true)
    expect(withPlans([{ ...plan, amount: { min: 2000, max: 1000 } }]).success).toBe(false)
    expect(withPlans([{ ...plan, window: { from: 200, to: 100 } }]).success).toBe(false)
    expect(withPlans([{ ...plan, repeat: { period: { kind: 'days', days: 0 }, until: null } }]).success).toBe(false)
    expect(withPlans([{ ...plan, repeat: { period: { kind: 'month' }, until: 50 } }]).success).toBe(false)
    expect(withPlans([{ ...plan, repeat: { period: { kind: 'month' }, until: null } }]).success).toBe(true)
    expect(withPlans(Array.from({ length: 51 }, () => plan)).success).toBe(false)
    const parsed = withPlans([plan])
    if (parsed.success) expect(parsed.data.plans[0]).toMatchObject({ closed: 0, repeat: null })
    expect(fundraiserCreateSchema.safeParse({ ...base, coverUrl: 'http://x.com/a.jpg' }).success).toBe(false)
    expect(fundraiserCreateSchema.safeParse({ ...base, coverUrl: 'javascript:alert(1)' }).success).toBe(false)
    expect(fundraiserCreateSchema.safeParse({ ...base, coverUrl: 'https://x.com/a.jpg' }).success).toBe(true)
  })

  it('збір: діапазон аудиторії валідується', () => {
    const base = { title: 'Збір', target: { amount: null, mode: 'fixed', onReach: 'continue' } }
    const ok = fundraiserCreateSchema.safeParse({ ...base, audience: { kind: 'range', label: 'квартира', min: 1, max: 120 } })
    expect(ok.success).toBe(true)
    expect(fundraiserCreateSchema.safeParse({ ...base, audience: { kind: 'range', label: 'квартира', min: 10, max: 1 } }).success).toBe(false)
  })

  it('платіж: сума - ціле додатне число копійок', () => {
    const base = { fid: '0abcdefghijkl', method: 'cash' }
    expect(paymentInputSchema.safeParse({ ...base, amount: 100 }).success).toBe(true)
    expect(paymentInputSchema.safeParse({ ...base, amount: 0 }).success).toBe(false)
    expect(paymentInputSchema.safeParse({ ...base, amount: 1.5 }).success).toBe(false)
    expect(paymentInputSchema.safeParse({ ...base, amount: -5 }).success).toBe(false)
    expect(paymentInputSchema.safeParse({ ...base, amount: 100, method: 'jar' }).success).toBe(false)
  })

  it('витрата: лише https-посилання', () => {
    const base = { fid: '0abcdefghijkl', title: 'Цегла', amount: 500 }
    expect(expenseInputSchema.safeParse({ ...base, links: ['https://a.com/1'] }).success).toBe(true)
    expect(expenseInputSchema.safeParse({ ...base, links: ['ftp://a.com/1'] }).success).toBe(false)
  })

  it('telegram: невідома підстановка відхиляється', () => {
    const base = { fid: '0abcdefghijkl', enabled: true, chatId: '-100123', onBank: true, onManual: true }
    expect(telegramSchema.safeParse({ ...base, template: 'Внесок {amount}' }).success).toBe(true)
    expect(telegramSchema.safeParse({ ...base, template: 'Від {name}' }).success).toBe(false)
  })

  it('колекція: patch може бути частковим', () => {
    expect(collectionUpdateSchema.safeParse({ cid: '1abcdefghijkl', patch: { title: 'Нова' } }).success).toBe(true)
  })
})

describe('jarLink', () => {
  it('будує посилання на поповнення за sendId і екранує зайве', () => {
    expect(jarLink('AbC123')).toBe('https://send.monobank.ua/AbC123')
    expect(jarLink('a/b?c')).toBe('https://send.monobank.ua/a%2Fb%3Fc')
  })
})

describe('mergePeopleIntoAudience', () => {
  const people = [
    { key: 'pa', name: 'Оля' },
    { key: 'pb', name: 'Іван' },
  ]

  it('для нового збору позиції отримують ключі людей зі списку', () => {
    expect(mergePeopleIntoAudience(null, people)).toEqual({
      label: 'учасник',
      kind: 'list',
      items: [
        { key: 'pa', name: 'Оля' },
        { key: 'pb', name: 'Іван' },
      ],
    })
  })

  it('повторне застосування зливає: оновлює імена за ключем, додає нових, нікого не видаляє', () => {
    const existing = { label: 'колега', kind: 'list' as const, items: [{ key: 'i1', name: 'Вручну' }, { key: 'pa', name: 'Олена (стара назва)' }] }
    const merged = mergePeopleIntoAudience(existing, [...people, { key: 'pc', name: 'Марта' }])
    expect(merged.label).toBe('колега')
    expect(merged.items).toEqual([
      { key: 'i1', name: 'Вручну' },
      { key: 'pa', name: 'Оля' },
      { key: 'pb', name: 'Іван' },
      { key: 'pc', name: 'Марта' },
    ])
  })

  it('діапазон замінюється списком із позначкою, що збереглась', () => {
    const merged = mergePeopleIntoAudience({ label: 'квартира', kind: 'range', min: 1, max: 10 }, people)
    expect(merged.kind).toBe('list')
    expect(merged.items).toHaveLength(2)
    expect(merged.label).toBe('квартира')
  })

  it('результат проходить нормалізацію словника збору, ключі людей зберігаються', () => {
    const merged = mergePeopleIntoAudience(null, people)
    const normalized = normalizeAudience(merged)
    expect(normalized?.kind === 'list' ? normalized.items.map((i) => i.key) : []).toEqual(['pa', 'pb'])
  })
})

describe('peopleListSaveSchema', () => {
  it('приймає список із ключами й без них, відхиляє порожню назву й порожні імена', () => {
    expect(peopleListSaveSchema.safeParse({ title: 'Колеги', people: [{ name: 'Оля' }, { key: 'pa', name: 'Іван' }] }).success).toBe(true)
    expect(peopleListSaveSchema.safeParse({ title: 'Колеги', people: [] }).success).toBe(true)
    expect(peopleListSaveSchema.safeParse({ title: '  ', people: [] }).success).toBe(false)
    expect(peopleListSaveSchema.safeParse({ title: 'Колеги', people: [{ name: ' ' }] }).success).toBe(false)
  })
})

describe('matchAudienceKey', () => {
  const a = normalizeAudience({ kind: 'list', label: 'колега', items: [{ key: 'pshared00001', name: 'Оля' }, { key: 'i2', name: 'Іван' }] })!
  const b = normalizeAudience({ kind: 'list', label: 'колега', items: [{ key: 'pshared00001', name: 'Олена' }, { key: 'x9', name: ' іван ' }, { name: 'Марта' }] })!
  const flats = normalizeAudience({ kind: 'range', label: 'квартира', min: 1, max: 10 })!
  const moreFlats = normalizeAudience({ kind: 'range', label: 'квартира', min: 5, max: 20 })!

  it('спільний ключ списку людей дає ту саму людину навіть після перейменування', () => {
    expect(matchAudienceKey({ audience: a, key: 'pshared00001' }, b)).toBe('pshared00001')
  })

  it('без спільного ключа шукає за імʼям без урахування регістру й пробілів', () => {
    expect(matchAudienceKey({ audience: a, key: 'i2' }, b)).toBe('x9')
  })

  it('нікого не знайшли - null; невідомий ключ джерела - null', () => {
    expect(matchAudienceKey({ audience: b, key: b.kind === 'list' ? (b.items[2]?.key ?? '') : '' }, a)).toBeNull()
    expect(matchAudienceKey({ audience: a, key: 'nope' }, b)).toBeNull()
  })

  it('діапазони зіставляються за номером у межах діапазону, список з діапазоном - ні', () => {
    expect(matchAudienceKey({ audience: flats, key: '7' }, moreFlats)).toBe('7')
    expect(matchAudienceKey({ audience: flats, key: '2' }, moreFlats)).toBeNull()
    expect(matchAudienceKey({ audience: flats, key: '7' }, a)).toBeNull()
    expect(matchAudienceKey({ audience: a, key: 'pshared00001' }, flats)).toBeNull()
  })
})
