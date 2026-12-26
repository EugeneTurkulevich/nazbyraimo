import { describe, expect, it } from 'vitest'
import { voteCastSchema, voteCreateSchema, voteMarkSchema } from './schemas'
import type { SocietySlot, VoteDoc } from './types'
import { ORGANIZER_KEY, choiceOf, fundVoters, planVoteFund, societyVoters, voteFundDescription, voteStatus, voteTally, voteViewers } from './votes'

const VID = 'AbCdEfGhIjKlMnOpQrSt'
const voters = [
  { key: 'a', name: 'Автор', uid: 'ua' },
  { key: 'b', name: 'Богдан', uid: 'ub' },
  { key: 'c', name: 'Ганна', uid: null },
  { key: 'd', name: 'Дмитро', uid: 'ud' },
]

const vote = (patch: Partial<VoteDoc> = {}): VoteDoc => ({
  id: 'v1',
  host: { kind: 'society', id: '3aaaaaaaaaaaa' },
  hostTitle: 'Двір',
  title: 'Пилосос',
  description: '',
  total: 1000,
  closesAt: 1_000,
  authorUid: 'ua',
  authorKey: 'a',
  voters,
  choices: { a: 'in' },
  marked: [],
  viewerUids: ['ua', 'ub', 'ud'],
  state: 'open',
  fid: null,
  createdAt: 0,
  updatedAt: 0,
  ...patch,
})

describe('статус голосування', () => {
  it('відкрите до дедлайну, закрите з моменту дедлайну', () => {
    expect(voteStatus(vote(), 999)).toBe('open')
    expect(voteStatus(vote(), 1_000)).toBe('closed')
    expect(voteStatus(vote(), 5_000)).toBe('closed')
  })

  it('скасоване лишається скасованим незалежно від часу', () => {
    expect(voteStatus(vote({ state: 'cancelled' }), 0)).toBe('cancelled')
    expect(voteStatus(vote({ state: 'cancelled' }), 9_999)).toBe('cancelled')
  })
})

describe('голоси', () => {
  it('автор завжди «беру участь», відсутній голос - «не беру участі»', () => {
    const v = vote({ choices: { b: 'in', d: 'out' } })
    expect(choiceOf(v, 'a')).toBe('in')
    expect(choiceOf(v, 'b')).toBe('in')
    expect(choiceOf(v, 'd')).toBe('out')
    expect(choiceOf(v, 'c')).toBe('out')
    expect(choiceOf(v, 'nobody')).toBe('out')
  })

  it('підрахунок: автор першим, явні відмови окремо від мовчазних', () => {
    const tally = voteTally(vote({ choices: { d: 'in', b: 'out' } }))
    expect(tally.yes.map((x) => x.key)).toEqual(['a', 'd'])
    expect(tally.no.map((x) => x.key)).toEqual(['b'])
    expect(tally.silent.map((x) => x.key)).toEqual(['c'])
  })

  it('автор у підрахунку навіть без запису голосу', () => {
    expect(voteTally(vote({ choices: {} })).yes.map((x) => x.key)).toEqual(['a'])
  })
})

describe('збір за результатами', () => {
  it('поки голосування відкрите, збір створити не можна', () => {
    expect(planVoteFund(vote({ choices: { b: 'in' } }), 500)).toEqual({ ok: false, reason: 'open' })
  })

  it('скасоване й уже оброблене не дають створити збір', () => {
    expect(planVoteFund(vote({ state: 'cancelled', choices: { b: 'in' } }), 2_000)).toEqual({ ok: false, reason: 'cancelled' })
    expect(planVoteFund(vote({ fid: '0abc', choices: { b: 'in' } }), 2_000)).toEqual({ ok: false, reason: 'created' })
  })

  it('ніхто, крім автора, не погодився: збір не створюється (рішення власника)', () => {
    expect(planVoteFund(vote({ choices: { a: 'in', b: 'out' } }), 2_000)).toEqual({ ok: false, reason: 'only-author' })
    expect(planVoteFund(vote({ choices: {} }), 2_000)).toEqual({ ok: false, reason: 'only-author' })
  })

  it('сума ділиться порівну між усіма учасниками, залишок копійок лишається автору', () => {
    const result = planVoteFund(vote({ total: 1000, choices: { b: 'in', d: 'in' } }), 2_000)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.plan.participants.map((x) => x.key)).toEqual(['a', 'b', 'd'])
    expect(result.plan.payers.map((x) => x.key)).toEqual(['b', 'd'])
    expect(result.plan.each).toBe(333)
    expect(result.plan.authorShare).toBe(334)
    expect(result.plan.target).toBe(666)
    // Разом із часткою автора виходить рівно загальна сума.
    expect(result.plan.target + result.plan.authorShare).toBe(1000)
  })

  it('без залишку всі частки однакові', () => {
    const result = planVoteFund(vote({ total: 900, choices: { b: 'in', d: 'in' } }), 2_000)
    expect(result.ok && [result.plan.each, result.plan.authorShare, result.plan.target]).toEqual([300, 300, 600])
  })

  it('двоє: автор і ще один ділять навпіл', () => {
    const result = planVoteFund(vote({ total: 1001, choices: { d: 'in' } }), 2_000)
    expect(result.ok && [result.plan.each, result.plan.authorShare, result.plan.target]).toEqual([500, 501, 500])
  })

  it('сума менша за кількість учасників: збір неможливий', () => {
    expect(planVoteFund(vote({ total: 2, choices: { b: 'in', d: 'in' } }), 2_000)).toEqual({ ok: false, reason: 'too-small' })
  })

  it('людина без акаунта, відмічена автором, теж учасник', () => {
    const result = planVoteFund(vote({ total: 600, choices: { c: 'in' }, marked: ['c'] }), 2_000)
    expect(result.ok && result.plan.payers.map((x) => x.key)).toEqual(['c'])
  })

  it('опис збору називає суму, кількість учасників і частки', () => {
    const v = vote({ total: 1000, description: 'Купуємо в магазині', choices: { b: 'in', d: 'in' } })
    const result = planVoteFund(v, 2_000)
    if (!result.ok) throw new Error('очікували план')
    const text = voteFundDescription(v, result.plan)
    expect(text).toContain('Купуємо в магазині')
    expect(text).toContain('учасників 3')
    expect(text).toMatch(/3,33/)
    expect(text).toMatch(/3,34/)
    expect(text).toContain('Автор')
    expect(voteFundDescription({ ...v, description: '' }, result.plan).startsWith('Загальна сума')).toBe(true)
  })
})

describe('склад тих, хто голосує', () => {
  const slot = (key: string, nick: string, status: SocietySlot['status'], uid: string | null): SocietySlot => ({ key, nick, status, uid, addedBy: null, addedAt: 0, joinedAt: null })

  it('товариство: вийшлих немає, акаунт лише в підтверджених', () => {
    const list = societyVoters([slot('a', 'Автор', 'member', 'ua'), slot('b', 'Богдан', 'named', null), slot('x', 'Хтось', 'left', 'ux'), slot('d', 'Дмитро', 'member', 'ud')])
    expect(list).toEqual([
      { key: 'a', name: 'Автор', uid: 'ua' },
      { key: 'b', name: 'Богдан', uid: null },
      { key: 'd', name: 'Дмитро', uid: 'ud' },
    ])
  })

  it('збір зі списком: організатор першим, акаунт у тих, хто приєднався до позиції', () => {
    const list = fundVoters(
      [
        { key: 'i1', name: 'Кв. 1' },
        { key: 'i2', name: 'Кв. 2' },
      ],
      [{ uid: 'u2', key: 'i2' }],
      { uid: 'owner', name: 'Організатор' },
    )
    expect(list).toEqual([
      { key: ORGANIZER_KEY, name: 'Організатор', uid: 'owner' },
      { key: 'i1', name: 'Кв. 1', uid: null },
      { key: 'i2', name: 'Кв. 2', uid: 'u2' },
    ])
  })

  it('бачать автор і всі, хто голосує через акаунт, без повторів', () => {
    expect(voteViewers(voters, 'ua').sort()).toEqual(['ua', 'ub', 'ud'])
    expect(voteViewers([], 'ua')).toEqual(['ua'])
  })
})

describe('схеми входу', () => {
  const base = { hostId: '3aaaaaaaaaaaa', title: 'Пилосос', total: 1000, closesAt: 5_000 }

  it('створення: назва й сума обовʼязкові, опис за замовчуванням порожній', () => {
    const ok = voteCreateSchema.safeParse(base)
    expect(ok.success && ok.data.description).toBe('')
    expect(voteCreateSchema.safeParse({ ...base, title: ' ' }).success).toBe(false)
    expect(voteCreateSchema.safeParse({ ...base, total: 0 }).success).toBe(false)
    expect(voteCreateSchema.safeParse({ ...base, total: 10.5 }).success).toBe(false)
    expect(voteCreateSchema.safeParse({ ...base, closesAt: -1 }).success).toBe(false)
  })

  it('голос і відмітка приймають лише «in» чи «out»', () => {
    expect(voteCastSchema.safeParse({ hostId: 'h', vid: VID, choice: 'in' }).success).toBe(true)
    expect(voteCastSchema.safeParse({ hostId: 'h', vid: VID, choice: 'maybe' }).success).toBe(false)
    expect(voteMarkSchema.safeParse({ hostId: 'h', vid: VID, key: 'c', choice: 'out' }).success).toBe(true)
    expect(voteMarkSchema.safeParse({ hostId: 'h', vid: VID, key: '', choice: 'in' }).success).toBe(false)
    expect(voteCastSchema.safeParse({ hostId: 'h', vid: 'x/y', choice: 'in' }).success).toBe(false)
  })
})
