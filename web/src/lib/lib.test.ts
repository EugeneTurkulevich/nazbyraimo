import { describe, expect, it } from 'vitest'
import { DAY, HOUR, MINUTE } from '@zbyraika/shared'
import { extractCode } from './codes'
import { avatarText, counterText, formatDayKey, formatLeft, gradientFor, initials, plural } from './format'
import { safeNext } from './nav'

describe('plural (українська множина)', () => {
  const forms: [string, string, string] = ['день', 'дні', 'днів']
  it.each([
    [1, 'день'],
    [2, 'дні'],
    [4, 'дні'],
    [5, 'днів'],
    [11, 'днів'],
    [12, 'днів'],
    [14, 'днів'],
    [21, 'день'],
    [22, 'дні'],
    [100, 'днів'],
    [101, 'день'],
  ])('%i → %s', (n, expected) => {
    expect(plural(n, forms)).toBe(expected)
  })
})

describe('counterText', () => {
  it('залишилось / прострочено / завершено / старт / триває', () => {
    expect(counterText({ kind: 'left', ms: 3 * DAY })).toEqual({ text: 'Залишилось 3 дні', tone: 'info' })
    expect(counterText({ kind: 'left', ms: 5 * HOUR }).tone).toBe('warning')
    expect(counterText({ kind: 'left', ms: 5 * HOUR }).text).toBe('Залишилось 5 годин')
    expect(counterText({ kind: 'overdue', ms: 2 * DAY })).toEqual({ text: 'Прострочено на 2 дні', tone: 'warning' })
    expect(counterText({ kind: 'completed', ms: 30 * DAY }).tone).toBe('success')
    expect(counterText({ kind: 'upcoming', ms: DAY }).text).toBe('Старт через 1 день')
    expect(counterText({ kind: 'open', ms: 10 * DAY }).text).toBe('Триває 10 днів')
  })
})

describe('текстові утиліти', () => {
  it('avatarText: номер для «квартира 18», ініціали для імен', () => {
    expect(avatarText('квартира 18')).toBe('18')
    expect(avatarText('Іван Петренко')).toBe('ІП')
    expect(avatarText('Бухгалтерія')).toBe('БУ')
    expect(initials('  ')).toBe('?')
  })

  it('gradientFor стабільний для однієї назви', () => {
    expect(gradientFor('Ремонт даху')).toBe(gradientFor('Ремонт даху'))
    expect(gradientFor('А')).not.toBe(gradientFor('Б'))
  })

  it('formatDayKey', () => {
    expect(formatDayKey('2026-10-13')).toMatch(/13/)
    expect(formatDayKey('broken')).toBe('broken')
  })
})

describe('extractCode', () => {
  it('дістає код із повного посилання, шляху і самого коду', () => {
    expect(extractCode('https://zbyraika.web.app/0abcdefghijkl')).toBe('0abcdefghijkl')
    expect(extractCode('https://zbyraika.web.app/0abcdefghijkl/manage?tab=x')).toBe('0abcdefghijkl')
    expect(extractCode('/2abcdefghijkl')).toBe('2abcdefghijkl')
    expect(extractCode('  1ABCDEFGHIJKL  ')).toBe('1abcdefghijkl')
    expect(extractCode('https://zbyraika.web.app/3abcdefghijkl')).toBe('3abcdefghijkl')
  })
  it('відхиляє сміття', () => {
    for (const bad of ['', '   ', 'login', 'https://x.com/login', '4abcdefghijkl', '0abc']) expect(extractCode(bad)).toBeNull()
  })
})

describe('safeNext', () => {
  it('пропускає лише внутрішні шляхи', () => {
    expect(safeNext('/0abcdefghijkl/manage')).toBe('/0abcdefghijkl/manage')
    expect(safeNext('/')).toBe('/')
    for (const bad of [null, '', 'https://evil.com', '//evil.com', 'javascript:alert(1)', '/\\evil.com']) expect(safeNext(bad)).toBe('/')
  })
})

describe('formatLeft (скільки лишилось до закриття)', () => {
  it.each([
    [0, 'менше хвилини'],
    [59_000, 'менше хвилини'],
    [MINUTE, '1 хв'],
    [45 * MINUTE, '45 хв'],
    [HOUR, '1 год'],
    [2 * HOUR + 15 * MINUTE, '2 год 15 хв'],
    [DAY, '1 д'],
    [3 * DAY + 4 * HOUR + 30 * MINUTE, '3 д 4 год'],
  ])('%i мс → %s', (ms, expected) => {
    expect(formatLeft(ms)).toBe(expected)
  })
})
