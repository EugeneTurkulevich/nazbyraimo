import { MAX_SOCIETY_SLOTS } from './schemas'
import type { Audience, SocietySlot } from './types'

/**
 * Чиста логіка складу товариства (`docs/ARCHITECTURE.md`, розділ 17): позиції, нік, вступ.
 * Функції не мутують вхід і не звертаються до Firestore, тому покриті юніт-тестами.
 */

/** Ключ порівняння ніків: без урахування регістру й крайніх пробілів. */
export const nickKey = (nick: string): string => nick.trim().toLocaleLowerCase('uk')

/** Нік зайнятий, якщо його має інша позиція, що не вийшла (нік вийшлої звільняється). */
export function nickTaken(slots: SocietySlot[], nick: string, exceptKey?: string): boolean {
  const wanted = nickKey(nick)
  return slots.some((slot) => slot.status !== 'left' && slot.key !== exceptKey && nickKey(slot.nick) === wanted)
}

/** Акаунти-учасники (для правил Firestore). */
export const memberUidsOf = (slots: SocietySlot[]): string[] =>
  slots.flatMap((slot) => (slot.status === 'member' && slot.uid ? [slot.uid] : []))

/** Позиція акаунта-учасника. */
export const slotOfUid = (slots: SocietySlot[], uid: string): SocietySlot | undefined =>
  slots.find((slot) => slot.status === 'member' && slot.uid === uid)

export type NamesResult = { ok: true; slots: SocietySlot[]; keys: string[] } | { ok: false; reason: 'full' | 'nick-taken'; nick?: string }

/** Додає позиції-імена (люди ще не підтвердили участь). Ніки мають бути унікальними й між собою. */
export function addNamedSlots(
  slots: SocietySlot[],
  names: string[],
  addedBy: string | null,
  now: number,
  newKey: () => string,
): NamesResult {
  if (slots.length + names.length > MAX_SOCIETY_SLOTS) return { ok: false, reason: 'full' }
  const next = [...slots]
  const keys: string[] = []
  for (const raw of names) {
    const nick = raw.trim()
    if (nickTaken(next, nick)) return { ok: false, reason: 'nick-taken', nick }
    const key = newKey()
    keys.push(key)
    next.push({ key, nick, status: 'named', uid: null, addedBy, addedAt: now, joinedAt: null })
  }
  return { ok: true, slots: next, keys }
}

export type PlaceResult =
  | { ok: true; slots: SocietySlot[]; key: string; /** Акаунт уже був учасником: нічого не змінено. */ already: boolean; /** Повернення на свою колишню позицію. */ rejoined: boolean; claimed: boolean }
  | { ok: false; reason: 'full' | 'nick-taken' | 'claim-invalid' }

export interface PlaceInput {
  uid: string
  nick: string
  /** «Це я»: ще не підтверджена позиція, яку займає людина. */
  claimKey?: string | null
  /** Позиція того, хто привів людину (ланцюжок запрошень). */
  addedBy: string | null
  now: number
  newKey: () => string
}

/**
 * Підтвердження участі акаунтом. Порядок: уже учасник (нічого не міняємо) → явне «це я» (позиція-імʼя) →
 * повернення на власну колишню позицію (борги й історія лишаються при ній) → нова позиція.
 */
export function placeMember(slots: SocietySlot[], input: PlaceInput): PlaceResult {
  const existing = slotOfUid(slots, input.uid)
  if (existing) return { ok: true, slots, key: existing.key, already: true, rejoined: false, claimed: false }

  const confirm = (key: string, patch: Partial<SocietySlot>): SocietySlot[] =>
    slots.map((slot) => {
      if (slot.key !== key) return slot
      const next: SocietySlot = { ...slot, status: 'member', uid: input.uid, joinedAt: input.now, ...patch }
      delete next.invited
      delete next.emailMask
      return next
    })

  if (input.claimKey) {
    const slot = slots.find((s) => s.key === input.claimKey)
    if (!slot || slot.status !== 'named') return { ok: false, reason: 'claim-invalid' }
    const nick = input.nick.trim() || slot.nick
    if (nickTaken(slots, nick, slot.key)) return { ok: false, reason: 'nick-taken' }
    return { ok: true, slots: confirm(slot.key, { nick }), key: slot.key, already: false, rejoined: false, claimed: true }
  }

  const own = slots.find((slot) => slot.status === 'left' && slot.uid === input.uid)
  if (own) {
    const nick = input.nick.trim() || own.nick
    if (nickTaken(slots, nick, own.key)) return { ok: false, reason: 'nick-taken' }
    return { ok: true, slots: confirm(own.key, { nick }), key: own.key, already: false, rejoined: true, claimed: false }
  }

  if (slots.length >= MAX_SOCIETY_SLOTS) return { ok: false, reason: 'full' }
  const nick = input.nick.trim()
  if (nickTaken(slots, nick)) return { ok: false, reason: 'nick-taken' }
  const key = input.newKey()
  const slot: SocietySlot = { key, nick, status: 'member', uid: input.uid, addedBy: input.addedBy, addedAt: input.now, joinedAt: input.now }
  return { ok: true, slots: [...slots, slot], key, already: false, rejoined: false, claimed: false }
}

/** Вихід: позиція лишається (історія, борги), але більше не учасник. */
export function leaveSlot(slots: SocietySlot[], uid: string): SocietySlot[] {
  return slots.map((slot) => (slot.status === 'member' && slot.uid === uid ? { ...slot, status: 'left' as const } : slot))
}

/** Зміна ніка своєї позиції. */
export function renameSlot(slots: SocietySlot[], key: string, nick: string): { ok: true; slots: SocietySlot[] } | { ok: false; reason: 'nick-taken' } {
  if (nickTaken(slots, nick, key)) return { ok: false, reason: 'nick-taken' }
  return { ok: true, slots: slots.map((slot) => (slot.key === key ? { ...slot, nick: nick.trim() } : slot)) }
}

/** Маска email для показу учасникам: `i***@gmail.com`. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.trim().split('@')
  const head = Array.from(local)[0] ?? ''
  return `${head}***@${domain}`
}

/**
 * Склад збору, призначеного на товариство: позиції, що не вийшли (учасники й імена), з їхніми ключами й ніками.
 * Хто вийшов - зникає з майбутнього складу, історія внесків за ключем лишається.
 */
export function societyAudience(slots: SocietySlot[], label = 'учасник'): Extract<Audience, { kind: 'list' }> {
  return { label, kind: 'list', items: slots.filter((slot) => slot.status !== 'left').map((slot) => ({ key: slot.key, name: slot.nick })) }
}

/**
 * Хто підтверджує повернення боргу цій позиції: її акаунт; для позиції без акаунта чи вийшлої - той, хто її додав
 * (рішення власника), а якщо й він вийшов, - перший учасник. Коли людина підтвердить участь, це переходить до неї.
 */
export function responsibleSlot(slots: SocietySlot[], key: string): SocietySlot | null {
  const members = slots.filter((slot) => slot.status === 'member' && slot.uid)
  const own = members.find((slot) => slot.key === key)
  if (own) return own
  const adder = slots.find((slot) => slot.key === key)?.addedBy
  return members.find((slot) => slot.key === adder) ?? members[0] ?? null
}

/**
 * Чи потрібне підтвердження, щоб повернення цій позиції було враховане: так, доки той, хто підтверджує, сам не вимкнув
 * «моє підтвердження не треба». Налаштування особисте й діє лише на надходження цієї людини.
 */
export const confirmationNeeded = (slots: SocietySlot[], key: string): boolean => responsibleSlot(slots, key)?.autoAccept !== true

/** Скільки учасників вимкнули підтвердження на прийом (для підказки «вимкнули всі»). */
export function autoAcceptCount(slots: SocietySlot[]): { off: number; total: number } {
  const members = slots.filter((slot) => slot.status === 'member')
  return { off: members.filter((slot) => slot.autoAccept === true).length, total: members.length }
}

/** Змінює особисте налаштування прийому повернень для акаунта-учасника. */
export function setAutoAccept(slots: SocietySlot[], uid: string, autoAccept: boolean): SocietySlot[] {
  return slots.map((slot) => {
    if (slot.status !== 'member' || slot.uid !== uid) return slot
    const next: SocietySlot = { ...slot, autoAccept }
    if (!autoAccept) delete next.autoAccept
    return next
  })
}
