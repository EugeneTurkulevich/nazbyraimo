import { describe, expect, it } from 'vitest'
import { MAX_SOCIETY_SLOTS } from './schemas'
import { addNamedSlots, autoAcceptCount, confirmationNeeded, leaveSlot, maskEmail, memberUidsOf, nickKey, nickTaken, placeMember, renameSlot, responsibleSlot, setAutoAccept, slotOfUid } from './society'
import type { SocietySlot } from './types'

let counter = 0
const newKey = () => `u${String(++counter).padStart(3, '0')}`
const slot = (patch: Partial<SocietySlot> & Pick<SocietySlot, 'key' | 'nick'>): SocietySlot => ({
  status: 'named',
  uid: null,
  addedBy: null,
  addedAt: 1,
  joinedAt: null,
  ...patch,
})
const member = (key: string, nick: string, uid: string) => slot({ key, nick, status: 'member', uid, joinedAt: 1 })

describe('нік', () => {
  it('порівнюється без урахування регістру й пробілів', () => {
    expect(nickKey('  Оля ')).toBe(nickKey('оЛЯ'))
    expect(nickTaken([member('u1', 'Оля', 'a')], ' ОЛЯ ')).toBe(true)
  })

  it('нік вийшлої позиції звільняється, власний нік не конфліктує сам із собою', () => {
    const slots = [slot({ key: 'u1', nick: 'Оля', status: 'left', uid: 'a' }), member('u2', 'Іван', 'b')]
    expect(nickTaken(slots, 'Оля')).toBe(false)
    expect(nickTaken(slots, 'Іван', 'u2')).toBe(false)
    expect(nickTaken(slots, 'іван')).toBe(true)
  })
})

describe('склад', () => {
  it('memberUids - лише підтверджені акаунти', () => {
    const slots = [member('u1', 'А', 'a'), slot({ key: 'u2', nick: 'Б' }), slot({ key: 'u3', nick: 'В', status: 'left', uid: 'c' })]
    expect(memberUidsOf(slots)).toEqual(['a'])
    expect(slotOfUid(slots, 'a')?.key).toBe('u1')
    expect(slotOfUid(slots, 'c')).toBeUndefined()
  })

  it('додає імена з ключами й відхиляє дублікати ніків та переповнення', () => {
    const base = [member('u1', 'Оля', 'a')]
    const ok = addNamedSlots(base, ['Іван', ' Марія '], 'u1', 5, newKey)
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.slots.map((s) => s.nick)).toEqual(['Оля', 'Іван', 'Марія'])
      expect(ok.slots[1]).toMatchObject({ status: 'named', uid: null, addedBy: 'u1', addedAt: 5 })
      expect(ok.keys).toHaveLength(2)
    }
    expect(addNamedSlots(base, ['іван', 'ІВАН'], 'u1', 5, newKey)).toEqual({ ok: false, reason: 'nick-taken', nick: 'ІВАН' })
    expect(addNamedSlots(base, ['оля'], 'u1', 5, newKey)).toMatchObject({ ok: false, reason: 'nick-taken' })
    const names = Array.from({ length: MAX_SOCIETY_SLOTS }, (_, i) => `n${i}`)
    expect(addNamedSlots(base, names, null, 5, newKey)).toEqual({ ok: false, reason: 'full' })
  })
})

describe('підтвердження участі', () => {
  const base = [member('u1', 'Оля', 'a'), slot({ key: 'u2', nick: 'Іван' })]
  const input = { uid: 'z', nick: 'Зіна', addedBy: 'u1', now: 9, newKey }

  it('нова позиція з ланцюжком запрошень', () => {
    const result = placeMember(base, input)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const created = result.slots.find((s) => s.key === result.key)
    expect(created).toMatchObject({ nick: 'Зіна', status: 'member', uid: 'z', addedBy: 'u1', joinedAt: 9 })
    expect(result).toMatchObject({ already: false, rejoined: false, claimed: false })
  })

  it('уже учасник - нічого не міняється', () => {
    const result = placeMember(base, { ...input, uid: 'a', nick: 'Інший' })
    expect(result).toMatchObject({ ok: true, already: true, key: 'u1' })
    if (result.ok) expect(result.slots).toBe(base)
  })

  it('«це я» займає наявне імʼя й знімає позначки запрошення', () => {
    const invited = [member('u1', 'Оля', 'a'), slot({ key: 'u2', nick: 'Іван', invited: true, emailMask: 'i***@x.ua', addedBy: 'u1' })]
    const result = placeMember(invited, { ...input, nick: '', claimKey: 'u2' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const claimed = result.slots.find((s) => s.key === 'u2')
    expect(claimed).toMatchObject({ nick: 'Іван', status: 'member', uid: 'z', addedBy: 'u1' })
    expect(claimed).not.toHaveProperty('invited')
    expect(claimed).not.toHaveProperty('emailMask')
    expect(result.claimed).toBe(true)
    expect(result.slots).toHaveLength(2)
  })

  it('«це я» не можна для підтвердженої чи вийшлої позиції й неіснуючого ключа', () => {
    expect(placeMember(base, { ...input, claimKey: 'u1' })).toEqual({ ok: false, reason: 'claim-invalid' })
    expect(placeMember(base, { ...input, claimKey: 'nope' })).toEqual({ ok: false, reason: 'claim-invalid' })
    const left = [slot({ key: 'u3', nick: 'Х', status: 'left', uid: 'q' })]
    expect(placeMember(left, { ...input, claimKey: 'u3' })).toEqual({ ok: false, reason: 'claim-invalid' })
  })

  it('нік зайнятий - відмова, у тому числі при «це я» зі зміною ніка', () => {
    expect(placeMember(base, { ...input, nick: 'олЯ' })).toEqual({ ok: false, reason: 'nick-taken' })
    expect(placeMember(base, { ...input, nick: 'оля', claimKey: 'u2' })).toEqual({ ok: false, reason: 'nick-taken' })
  })

  it('повернення після виходу відновлює колишню позицію, а не створює нову', () => {
    const slots = leaveSlot([member('u1', 'Оля', 'a'), member('u2', 'Іван', 'b')], 'b')
    expect(slots[1]).toMatchObject({ status: 'left', uid: 'b' })
    const back = placeMember(slots, { ...input, uid: 'b', nick: '' })
    expect(back.ok).toBe(true)
    if (!back.ok) return
    expect(back).toMatchObject({ rejoined: true, key: 'u2' })
    expect(back.slots).toHaveLength(2)
    expect(back.slots[1]).toMatchObject({ status: 'member', uid: 'b', nick: 'Іван' })
  })

  it('нік вийшлого вільний для інших', () => {
    const slots = leaveSlot([member('u1', 'Оля', 'a'), member('u2', 'Іван', 'b')], 'b')
    expect(placeMember(slots, { ...input, nick: 'Іван' }).ok).toBe(true)
  })

  it('переповнення складу', () => {
    const full = Array.from({ length: MAX_SOCIETY_SLOTS }, (_, i) => slot({ key: `u${i}`, nick: `n${i}` }))
    expect(placeMember(full, input)).toEqual({ ok: false, reason: 'full' })
  })
})

describe('зміна ніка й маска', () => {
  it('перейменовує свою позицію з перевіркою унікальності', () => {
    const slots = [member('u1', 'Оля', 'a'), member('u2', 'Іван', 'b')]
    expect(renameSlot(slots, 'u1', 'олЯ')).toMatchObject({ ok: true })
    expect(renameSlot(slots, 'u1', 'іван')).toEqual({ ok: false, reason: 'nick-taken' })
    const done = renameSlot(slots, 'u1', '  Ольга ')
    expect(done.ok && done.slots[0]?.nick).toBe('Ольга')
  })

  it('маска email ховає локальну частину', () => {
    expect(maskEmail('ivan@gmail.com')).toBe('i***@gmail.com')
    expect(maskEmail(' Ольга@ukr.net')).toBe('О***@ukr.net')
  })
})

describe('прийом повернень: особисте «моє підтвердження не треба»', () => {
  const slots = [
    member('u1', 'Оля', 'a'),
    member('u2', 'Іван', 'b'),
    slot({ key: 'u3', nick: 'Імʼя', addedBy: 'u2' }),
    slot({ key: 'u4', nick: 'Вийшов', status: 'left', uid: 'c', addedBy: 'u1' }),
  ]

  it('підтверджує сам кредитор; за позицію без акаунта чи вийшлу - той, хто її додав', () => {
    expect(responsibleSlot(slots, 'u1')?.key).toBe('u1')
    expect(responsibleSlot(slots, 'u3')?.key).toBe('u2')
    expect(responsibleSlot(slots, 'u4')?.key).toBe('u1')
    // Той, хто додав, вийшов: перший учасник.
    const orphan = [member('u1', 'Оля', 'a'), slot({ key: 'u5', nick: 'Х', addedBy: 'gone' })]
    expect(responsibleSlot(orphan, 'u5')?.key).toBe('u1')
    expect(responsibleSlot([], 'u1')).toBeNull()
  })

  it('за замовчуванням підтвердження потрібне; вимкнення діє лише на надходження цієї людини', () => {
    expect(confirmationNeeded(slots, 'u1')).toBe(true)
    const off = setAutoAccept(slots, 'a', true)
    expect(off.find((s) => s.key === 'u1')?.autoAccept).toBe(true)
    expect(confirmationNeeded(off, 'u1')).toBe(false)
    expect(confirmationNeeded(off, 'u2')).toBe(true)
    // Борг перед позицією без акаунта підтверджує той, хто її додав: його налаштування й діє.
    expect(confirmationNeeded(off, 'u3')).toBe(true)
    expect(confirmationNeeded(setAutoAccept(slots, 'b', true), 'u3')).toBe(false)
  })

  it('увімкнення знову прибирає прапорець; чужий акаунт і вийшлий нічого не змінюють', () => {
    const off = setAutoAccept(slots, 'a', true)
    const on = setAutoAccept(off, 'a', false)
    expect(on.find((s) => s.key === 'u1')).not.toHaveProperty('autoAccept')
    expect(setAutoAccept(slots, 'nobody', true)).toEqual(slots)
    expect(setAutoAccept(slots, 'c', true)).toEqual(slots)
  })

  it('лічильник: скільки учасників вимкнули (вийшлі й імена не рахуються)', () => {
    expect(autoAcceptCount(slots)).toEqual({ off: 0, total: 2 })
    expect(autoAcceptCount(setAutoAccept(setAutoAccept(slots, 'a', true), 'b', true))).toEqual({ off: 2, total: 2 })
  })

  it('новий учасник за замовчуванням підтверджує: «вимкнули всі» не переписує його вибір', () => {
    const allOff = setAutoAccept(setAutoAccept(slots, 'a', true), 'b', true)
    const joined = placeMember(allOff, { uid: 'z', nick: 'Нова', addedBy: 'u1', now: 5, newKey })
    expect(joined.ok).toBe(true)
    if (!joined.ok) return
    expect(autoAcceptCount(joined.slots)).toEqual({ off: 2, total: 3 })
    expect(confirmationNeeded(joined.slots, joined.key)).toBe(true)
    // Той, хто вимкнув, лишається вимкненим і при поверненні.
    const left = leaveSlot(allOff, 'a')
    const back = placeMember(left, { uid: 'a', nick: '', addedBy: null, now: 6, newKey })
    expect(back.ok && confirmationNeeded(back.slots, 'u1')).toBe(false)
  })
})
