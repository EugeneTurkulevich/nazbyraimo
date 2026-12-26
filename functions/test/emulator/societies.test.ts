import { beforeEach, describe, expect, it } from 'vitest'
import {
  MAX_SOCIETIES_PER_USER,
  SOCIETY_QR_MINUTES,
  type InboxDoc,
  type SocietyDoc,
  type SocietyInviteDoc,
  type SocietyListItem,
} from '@zbyraika/shared'
import type { Actor } from '../../src/core'
import {
  acceptInbox,
  addSocietyNames,
  createSlotInvite,
  createSociety,
  createSocietyQr,
  declineInbox,
  inviteAccounts,
  inviteByEmail,
  joinSociety,
  leaveSociety,
  previewSocietyJoin,
  purgeExpiredInvites,
  removeSocietySlot,
  renameSociety,
  setProfileNick,
  setSocietyNick,
  syncEmailInvites,
} from '../../src/societies'
import { createFundraiser } from '../../src/fundraisers'
import { claimReceipt } from '../../src/members'
import { addPayment } from '../../src/payments'
import { clearDb, fundraiserInput, makeDeps, owner, read, readAll, stranger, member, T0, type TestDeps } from './helpers'

let deps: TestDeps

beforeEach(async () => {
  await clearDb()
  deps = makeDeps()
})

const code = (error: unknown) => (error as { code?: string }).code

async function expectCode(promise: Promise<unknown>, expected: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error, `очікувалась помилка ${expected}`).not.toBeNull()
  expect(code(error)).toBe(expected)
}

const society = async (sid: string) => (await read<SocietyDoc>(`societies/${sid}`)) as SocietyDoc
const listItem = (uid: string, sid: string) => read<SocietyListItem>(`users/${uid}/societies/${sid}`)
const inbox = (uid: string) => readAll<InboxDoc>(`users/${uid}/inbox`)
const slotOf = (s: SocietyDoc, uid: string) => s.slots.find((slot) => slot.uid === uid && slot.status === 'member')

const olya: Actor = { uid: 'olya', displayName: 'Оля', email: 'olya@example.com', emailVerified: true }
const ivan: Actor = { uid: 'ivan', displayName: 'Іван', email: 'ivan@example.com', emailVerified: true }
const zina: Actor = { uid: 'zina', displayName: 'Зіна' }

/** Товариство від імені власника з одним іменем. */
async function make(names: string[] = [], actor: Actor = owner) {
  const { sid, key } = await createSociety(deps, actor, { title: 'Сусіди', names })
  return { sid, key }
}

describe('нік профілю', () => {
  it('зберігається в профілі й підставляється при створенні товариства', async () => {
    await setProfileNick(deps, owner, { nick: '  Босс ' })
    expect(await read('users/owner')).toMatchObject({ nick: 'Босс' })
    const { sid } = await make()
    expect(slotOf(await society(sid), owner.uid)?.nick).toBe('Босс')
  })

  it('без профільного ніка береться імʼя акаунта', async () => {
    const { sid } = await make()
    expect(slotOf(await society(sid), owner.uid)?.nick).toBe('Власник')
  })

  it('порожній нік - помилка', async () => {
    await expectCode(setProfileNick(deps, owner, { nick: '   ' }), 'invalid-argument')
  })
})

describe('створення', () => {
  it('творець автоматично учасник, імена - позиції без акаунта, ключі унікальні', async () => {
    const { sid, key } = await make(['Марія', 'Петро'])
    const doc = await society(sid)
    expect(doc).toMatchObject({ title: 'Сусіди', memberUids: [owner.uid], attachments: [] })
    expect(doc.slots).toHaveLength(3)
    expect(doc.slots[0]).toMatchObject({ key, nick: 'Власник', status: 'member', uid: owner.uid, addedBy: null })
    expect(doc.slots.slice(1)).toMatchObject([
      { nick: 'Марія', status: 'named', uid: null, addedBy: key },
      { nick: 'Петро', status: 'named', uid: null, addedBy: key },
    ])
    expect(new Set(doc.slots.map((s) => s.key)).size).toBe(3)
    expect(doc.slots.every((s) => /^u[a-z0-9]{12}$/.test(s.key))).toBe(true)
    expect(await listItem(owner.uid, sid)).toMatchObject({ sid, title: 'Сусіди', key, nick: 'Власник' })
  })

  it('власний нік творця й відхилення дублікатів ніків', async () => {
    const { sid } = await createSociety(deps, owner, { title: 'Клуб', nick: 'Шеф', names: ['Марія'] })
    expect(slotOf(await society(sid), owner.uid)?.nick).toBe('Шеф')
    await expectCode(createSociety(deps, owner, { title: 'Клуб', names: ['Марія', 'марія'] }), 'already-exists')
    await expectCode(createSociety(deps, owner, { title: 'Клуб', nick: 'Оля', names: ['оля'] }), 'already-exists')
  })

  it('не більше 20 товариств на акаунт', async () => {
    for (let i = 0; i < MAX_SOCIETIES_PER_USER; i++) await make()
    deps.clock.t += 2 * 3_600_000 // ліміт частоти створення вже не заважає
    await expectCode(createSociety(deps, owner, { title: 'Двадцять перше' }), 'failed-precondition')
  })
})

describe('склад і нік', () => {
  it('будь-який учасник додає імена, перейменовує товариство й змінює свій нік', async () => {
    const { sid } = await make()
    const qr = await createSocietyQr(deps, owner, { sid })
    await joinSociety(deps, olya, { token: qr.token, nick: 'Олюня' })

    const added = await addSocietyNames(deps, olya, { sid, names: ['Тарас'] })
    expect(added.keys).toHaveLength(1)
    await renameSociety(deps, olya, { sid, title: 'Будинок 5' })
    await setSocietyNick(deps, olya, { sid, nick: 'Оля К.' })

    const doc = await society(sid)
    expect(doc.title).toBe('Будинок 5')
    expect(slotOf(doc, olya.uid)?.nick).toBe('Оля К.')
    expect(doc.slots.find((s) => s.key === added.keys[0])).toMatchObject({ nick: 'Тарас', addedBy: slotOf(doc, olya.uid)?.key })
    // Назва й нік потрапляють у списки «мої товариства» всіх учасників.
    expect(await listItem(owner.uid, sid)).toMatchObject({ title: 'Будинок 5' })
    expect(await listItem(olya.uid, sid)).toMatchObject({ title: 'Будинок 5', nick: 'Оля К.' })
  })

  it('нік унікальний без урахування регістру; свій не конфліктує', async () => {
    const { sid } = await make(['Марія'])
    await expectCode(addSocietyNames(deps, owner, { sid, names: ['МАРІЯ'] }), 'already-exists')
    await expectCode(setSocietyNick(deps, owner, { sid, nick: 'марія' }), 'already-exists')
    await setSocietyNick(deps, owner, { sid, nick: 'власник' })
  })

  it('стороння людина не бачить і не змінює товариство', async () => {
    const { sid } = await make()
    await expectCode(renameSociety(deps, stranger, { sid, title: 'Хак' }), 'not-found')
    await expectCode(addSocietyNames(deps, stranger, { sid, names: ['Х'] }), 'not-found')
    await expectCode(createSocietyQr(deps, stranger, { sid }), 'not-found')
    await expectCode(leaveSociety(deps, stranger, { sid }), 'not-found')
    await expectCode(setSocietyNick(deps, stranger, { sid, nick: 'Х' }), 'not-found')
    await expectCode(renameSociety(deps, owner, { sid: 'zzz', title: 'Х' }), 'invalid-argument')
  })

  it('імʼя без акаунта можна прибрати, підтверджену участь - ні', async () => {
    const { sid, key } = await make(['Помилка'])
    const doc = await society(sid)
    const named = doc.slots.find((s) => s.status === 'named')!
    await expectCode(removeSocietySlot(deps, owner, { sid, key }), 'failed-precondition')
    await removeSocietySlot(deps, owner, { sid, key: named.key })
    expect((await society(sid)).slots).toHaveLength(1)
    await expectCode(removeSocietySlot(deps, owner, { sid, key: named.key }), 'not-found')
  })
})

describe('вихід', () => {
  it('позиція лишається як left, список виходить, нік звільняється', async () => {
    const { sid } = await make()
    const qr = await createSocietyQr(deps, owner, { sid })
    await joinSociety(deps, olya, { token: qr.token, nick: 'Оля' })
    expect(await leaveSociety(deps, olya, { sid })).toEqual({ dissolved: false })

    const doc = await society(sid)
    expect(doc.memberUids).toEqual([owner.uid])
    expect(doc.slots.find((s) => s.uid === olya.uid)).toMatchObject({ status: 'left', nick: 'Оля' })
    expect(await listItem(olya.uid, sid)).toBeUndefined()
    await expectCode(renameSociety(deps, olya, { sid, title: 'Х' }), 'not-found')
    // Нік вийшлої звільнився.
    await addSocietyNames(deps, owner, { sid, names: ['Оля'] })
  })

  it('останній, хто вийшов, ліквідує товариство разом із запрошеннями', async () => {
    const { sid, key } = await make(['Імʼя'])
    await createSocietyQr(deps, owner, { sid })
    const slotNick = (await society(sid)).slots.find((s) => s.status === 'named')!
    await createSlotInvite(deps, owner, { sid, key: slotNick.key })
    expect(await readAll('societyInvites')).toHaveLength(2)
    expect(await leaveSociety(deps, owner, { sid })).toEqual({ dissolved: true })
    expect(await read(`societies/${sid}`)).toBeUndefined()
    expect(await listItem(owner.uid, sid)).toBeUndefined()
    expect(await readAll('societyInvites')).toHaveLength(0)
    expect(key).toBeTruthy()
  })

  it('повернення після виходу відновлює колишню позицію', async () => {
    const { sid } = await make()
    const qr1 = await createSocietyQr(deps, owner, { sid })
    const first = await joinSociety(deps, olya, { token: qr1.token, nick: 'Оля' })
    await leaveSociety(deps, olya, { sid })
    const qr2 = await createSocietyQr(deps, owner, { sid })
    const again = await joinSociety(deps, olya, { token: qr2.token })
    expect(again.key).toBe(first.key)
    expect((await society(sid)).slots).toHaveLength(2)
    expect(slotOf(await society(sid), olya.uid)).toMatchObject({ nick: 'Оля', status: 'member' })
  })
})

describe('QR-запрошення', () => {
  it('короткоживучий токен: діє 10 хвилин, багаторазовий, ланцюжок addedBy', async () => {
    const { sid, key } = await make()
    const qr = await createSocietyQr(deps, owner, { sid })
    expect(qr.expiresAt).toBe(T0 + SOCIETY_QR_MINUTES * 60_000)

    const a = await joinSociety(deps, olya, { token: qr.token, nick: 'Оля' })
    const b = await joinSociety(deps, ivan, { token: qr.token, nick: 'Іван' })
    expect(a.already).toBe(false)
    const doc = await society(sid)
    expect(doc.memberUids.sort()).toEqual(['ivan', 'olya', 'owner'])
    expect(doc.slots.find((s) => s.key === a.key)).toMatchObject({ addedBy: key, status: 'member', uid: 'olya' })
    expect(doc.slots.find((s) => s.key === b.key)).toMatchObject({ addedBy: key })

    // Ланцюжок: Оля показує свій QR - Зіна приєднується від її імені.
    const olyaQr = await createSocietyQr(deps, olya, { sid })
    const c = await joinSociety(deps, zina, { token: olyaQr.token, nick: 'Зіна' })
    expect((await society(sid)).slots.find((s) => s.key === c.key)?.addedBy).toBe(a.key)
    expect(await listItem(zina.uid, sid)).toMatchObject({ key: c.key, nick: 'Зіна' })
  })

  it('після строку токен недійсний', async () => {
    const { sid } = await make()
    const qr = await createSocietyQr(deps, owner, { sid })
    deps.clock.t += SOCIETY_QR_MINUTES * 60_000 + 1
    await expectCode(joinSociety(deps, olya, { token: qr.token, nick: 'Оля' }), 'not-found')
    await expectCode(previewSocietyJoin(deps, olya, { token: qr.token }), 'not-found')
    expect((await society(sid)).memberUids).toEqual([owner.uid])
  })

  it('повторне підтвердження того, хто вже в товаристві, нічого не міняє', async () => {
    const { sid } = await make()
    const qr = await createSocietyQr(deps, owner, { sid })
    const first = await joinSociety(deps, olya, { token: qr.token, nick: 'Оля' })
    const second = await joinSociety(deps, olya, { token: qr.token, nick: 'Інший' })
    expect(second).toMatchObject({ key: first.key, already: true })
    expect((await society(sid)).slots).toHaveLength(2)
  })

  it('«це я»: займає наявне імʼя; підтверджену позицію не можна', async () => {
    const { sid } = await make(['Марія'])
    const named = (await society(sid)).slots.find((s) => s.status === 'named')!
    const qr = await createSocietyQr(deps, owner, { sid })
    const joined = await joinSociety(deps, olya, { token: qr.token, claimKey: named.key })
    expect(joined.key).toBe(named.key)
    const doc = await society(sid)
    expect(doc.slots).toHaveLength(2)
    expect(doc.slots.find((s) => s.key === named.key)).toMatchObject({ status: 'member', uid: 'olya', nick: 'Марія' })
    await expectCode(joinSociety(deps, ivan, { token: qr.token, claimKey: named.key, nick: 'Хтось' }), 'failed-precondition')
  })

  it('нік зайнятий - людина вибирає інший', async () => {
    const { sid } = await make()
    const qr = await createSocietyQr(deps, owner, { sid })
    await expectCode(joinSociety(deps, olya, { token: qr.token, nick: 'власник' }), 'already-exists')
    await joinSociety(deps, olya, { token: qr.token, nick: 'Оля' })
  })

  it('перегляд до вступу: назва, хто запросив, ще не підтверджені імена; склад не розкривається', async () => {
    const { sid } = await make(['Марія'])
    await setProfileNick(deps, olya, { nick: 'Олюня' })
    const qr = await createSocietyQr(deps, owner, { sid })
    const preview = await previewSocietyJoin(deps, olya, { token: qr.token })
    expect(preview).toMatchObject({ kind: 'qr', title: 'Сусіди', fromNick: 'Власник', sid: null, suggestedNick: 'Олюня', slot: null })
    expect(preview.pending.map((p) => p.nick)).toEqual(['Марія'])
    expect(JSON.stringify(preview)).not.toContain('"uid"')
    expect(await previewSocietyJoin(deps, owner, { token: qr.token })).toMatchObject({ sid })
  })

  it('невдалі спроби лімітуються', async () => {
    for (let i = 0; i < 10; i++) await expectCode(joinSociety(deps, zina, { token: `невірний-токен-${i}-xxxxx` }), 'not-found')
    await expectCode(joinSociety(deps, zina, { token: 'ще-один-невірний-токен-xx' }), 'resource-exhausted')
  })

  it('ліміт 20 товариств діє і при вступі', async () => {
    for (let i = 0; i < MAX_SOCIETIES_PER_USER; i++) await make([], olya)
    const { sid } = await make()
    const qr = await createSocietyQr(deps, owner, { sid })
    await expectCode(joinSociety(deps, olya, { token: qr.token, nick: 'Оля' }), 'failed-precondition')
  })

  it('учасник товариства не може створити токен чужого', async () => {
    const { sid } = await make()
    const other = await make([], olya)
    await expectCode(createSocietyQr(deps, olya, { sid }), 'not-found')
    expect(other.sid).not.toBe(sid)
  })
})

describe('посилання на позицію', () => {
  it('одноразове: займає саме цю позицію й гасне', async () => {
    const { sid } = await make(['Марія'])
    const named = (await society(sid)).slots.find((s) => s.status === 'named')!
    const link = await createSlotInvite(deps, owner, { sid, key: named.key })
    // Повторний запит повертає те саме посилання.
    expect((await createSlotInvite(deps, owner, { sid, key: named.key })).token).toBe(link.token)
    expect((await society(sid)).slots.find((s) => s.key === named.key)?.invited).toBe(true)

    const preview = await previewSocietyJoin(deps, olya, { token: link.token })
    expect(preview).toMatchObject({ kind: 'slot', slot: { key: named.key, nick: 'Марія' }, pending: [] })

    const joined = await joinSociety(deps, olya, { token: link.token, nick: 'Марічка' })
    expect(joined.key).toBe(named.key)
    const slot = (await society(sid)).slots.find((s) => s.key === named.key)!
    expect(slot).toMatchObject({ status: 'member', uid: 'olya', nick: 'Марічка' })
    expect(slot).not.toHaveProperty('invited')
    await expectCode(joinSociety(deps, ivan, { token: link.token }), 'not-found')
  })

  it('для підтвердженої позиції посилання не створюється', async () => {
    const { sid, key } = await make()
    await expectCode(createSlotInvite(deps, owner, { sid, key }), 'failed-precondition')
    await expectCode(createSlotInvite(deps, owner, { sid, key: 'nope' }), 'not-found')
  })

  it('учасник, що відкрив чужу позицію, не спалює посилання', async () => {
    const { sid } = await make(['Марія'])
    const named = (await society(sid)).slots.find((s) => s.status === 'named')!
    const link = await createSlotInvite(deps, owner, { sid, key: named.key })
    expect(await joinSociety(deps, owner, { token: link.token })).toMatchObject({ already: true })
    await joinSociety(deps, olya, { token: link.token, nick: 'Марічка' })
  })
})

describe('запрошення наявних акаунтів', () => {
  async function fundWithMember() {
    const { fid } = await createFundraiser(deps, owner, fundraiserInput())
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash' })
    await claimReceipt(deps, member, { code: receiptCode })
    return fid
  }

  it('учасник мого збору отримує запрошення у вхідний ящик, приймає його й обирає нік', async () => {
    const fid = await fundWithMember()
    const { sid, key } = await make()
    expect(await inviteAccounts(deps, owner, { sid, targets: [{ from: 'fundraiser', fid, uid: member.uid }] })).toEqual({ invited: 1 })
    // Повторне запрошення нічого не дублює.
    expect(await inviteAccounts(deps, owner, { sid, targets: [{ from: 'fundraiser', fid, uid: member.uid }] })).toEqual({ invited: 0 })

    const items = await inbox(member.uid)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'society.invite', sid, title: 'Сусіди', fromNick: 'Власник' })
    // До підтвердження в складі людини немає.
    expect((await society(sid)).slots).toHaveLength(1)

    const accepted = await acceptInbox(deps, member, { id: items[0]!.id, nick: 'Сусід' })
    const doc = await society(sid)
    expect(doc.slots.find((s) => s.key === accepted.key)).toMatchObject({ nick: 'Сусід', uid: member.uid, addedBy: key })
    expect(await inbox(member.uid)).toHaveLength(0)
    expect(await read(`societyInvites/${items[0]!.id}`)).toBeUndefined()
    expect(await listItem(member.uid, sid)).toMatchObject({ nick: 'Сусід' })
  })

  it('можна запросити лише учасника власного збору', async () => {
    const fid = await fundWithMember()
    const { sid } = await make()
    // Чужий збір, людина не учасник, неіснуючий акаунт - нічого не створюється.
    expect(await inviteAccounts(deps, olya, { sid: (await make([], olya)).sid, targets: [{ from: 'fundraiser', fid, uid: member.uid }] })).toEqual({ invited: 0 })
    expect(await inviteAccounts(deps, owner, { sid, targets: [{ from: 'fundraiser', fid, uid: 'nobody' }] })).toEqual({ invited: 0 })
    expect(await inbox(member.uid)).toHaveLength(0)
  })

  it('учасник іншого мого товариства: запрошення за ключем позиції', async () => {
    const first = await make()
    const qr = await createSocietyQr(deps, owner, { sid: first.sid })
    const joined = await joinSociety(deps, olya, { token: qr.token, nick: 'Оля' })
    const second = await make()
    expect(await inviteAccounts(deps, owner, { sid: second.sid, targets: [{ from: 'society', sid: first.sid, key: joined.key }] })).toEqual({ invited: 1 })
    expect(await inbox(olya.uid)).toHaveLength(1)
    // Не учасник товариства-джерела не може брати звідти людей.
    expect(await inviteAccounts(deps, stranger, { sid: (await make([], stranger)).sid, targets: [{ from: 'society', sid: first.sid, key: joined.key }] })).toEqual({ invited: 0 })
  })

  it('адресат може відхилити, чужий прийняти не може', async () => {
    const fid = await fundWithMember()
    const { sid } = await make()
    await inviteAccounts(deps, owner, { sid, targets: [{ from: 'fundraiser', fid, uid: member.uid }] })
    const item = (await inbox(member.uid))[0]!
    await expectCode(acceptInbox(deps, stranger, { id: item.id }), 'not-found')
    await declineInbox(deps, member, { id: item.id })
    expect(await inbox(member.uid)).toHaveLength(0)
    expect(await read(`societyInvites/${item.id}`)).toBeUndefined()
    // Після відмови можна запросити знову.
    expect(await inviteAccounts(deps, owner, { sid, targets: [{ from: 'fundraiser', fid, uid: member.uid }] })).toEqual({ invited: 1 })
  })

  it('учасник, що вже є в товаристві, повторно не запрошується', async () => {
    const fid = await fundWithMember()
    const { sid } = await make()
    const qr = await createSocietyQr(deps, owner, { sid })
    await joinSociety(deps, member, { token: qr.token, nick: 'Сусід' })
    expect(await inviteAccounts(deps, owner, { sid, targets: [{ from: 'fundraiser', fid, uid: member.uid }] })).toEqual({ invited: 0 })
  })
})

describe('запрошення за email', () => {
  it('лишає в складі імʼя з маскою; сам email не зберігається; після входу з тим самим email запрошення зʼявляється', async () => {
    const { sid } = await make()
    const { key } = await inviteByEmail(deps, owner, { sid, email: 'Olya@Example.com', nick: 'Оля' })
    expect(key).toBeTruthy()
    const doc = await society(sid)
    expect(doc.slots.find((s) => s.key === key)).toMatchObject({ nick: 'Оля', status: 'named', invited: true, emailMask: 'o***@example.com' })

    const stored = JSON.stringify(await readAll('societyInvites')) + JSON.stringify(doc)
    expect(stored).not.toContain('olya@example.com')
    expect(stored).not.toContain('Olya@')

    // Акаунт із непідтвердженою поштою нічого не бачить.
    expect(await syncEmailInvites(deps, { uid: 'olya', email: 'olya@example.com', emailVerified: false })).toEqual({ added: 0 })
    expect(await syncEmailInvites(deps, ivan)).toEqual({ added: 0 })
    expect(await syncEmailInvites(deps, olya)).toEqual({ added: 1 })
    // Повторна синхронізація нічого не дублює.
    expect(await syncEmailInvites(deps, olya)).toEqual({ added: 0 })

    const item = (await inbox(olya.uid))[0]!
    expect(item).toMatchObject({ sid, fromNick: 'Власник' })
    await expectCode(acceptInbox(deps, ivan, { id: item.id }), 'not-found')
    const accepted = await acceptInbox(deps, olya, { id: item.id })
    expect(accepted.key).toBe(key)
    const after = (await society(sid)).slots.find((s) => s.key === key)!
    expect(after).toMatchObject({ status: 'member', uid: 'olya', nick: 'Оля' })
    expect(after).not.toHaveProperty('invited')
    expect(await readAll('societyInvites')).toHaveLength(0)
  })

  it('якщо акаунт із підтвердженою поштою вже є, запрошення одразу в його скриньці', async () => {
    deps.authMock.getUserByEmail.mockResolvedValueOnce({ uid: 'ivan', emailVerified: true })
    const { sid } = await make()
    await inviteByEmail(deps, owner, { sid, email: 'ivan@example.com', nick: 'Іван' })
    expect(await inbox(ivan.uid)).toHaveLength(1)
    const accepted = await acceptInbox(deps, ivan, { id: (await inbox(ivan.uid))[0]!.id })
    expect(slotOf(await society(sid), 'ivan')?.key).toBe(accepted.key)
  })

  it('акаунт із непідтвердженою поштою скриньки не отримує', async () => {
    deps.authMock.getUserByEmail.mockResolvedValueOnce({ uid: 'ivan', emailVerified: false })
    const { sid } = await make()
    await inviteByEmail(deps, owner, { sid, email: 'ivan@example.com', nick: 'Іван' })
    expect(await inbox(ivan.uid)).toHaveLength(0)
  })

  it('людина, що вже в товаристві, - тиха відсутність дії', async () => {
    deps.authMock.getUserByEmail.mockResolvedValueOnce({ uid: 'owner', emailVerified: true })
    const { sid } = await make()
    expect(await inviteByEmail(deps, owner, { sid, email: 'o@example.com', nick: 'Я' })).toEqual({ key: null })
    expect((await society(sid)).slots).toHaveLength(1)
  })

  it('відмова знімає позначку запрошення, але імʼя лишається', async () => {
    const { sid } = await make()
    const { key } = await inviteByEmail(deps, owner, { sid, email: 'olya@example.com', nick: 'Оля' })
    await syncEmailInvites(deps, olya)
    await declineInbox(deps, olya, { id: (await inbox(olya.uid))[0]!.id })
    const slot = (await society(sid)).slots.find((s) => s.key === key)!
    expect(slot).toMatchObject({ nick: 'Оля', status: 'named' })
    expect(slot).not.toHaveProperty('invited')
    expect(await readAll('societyInvites')).toHaveLength(0)
  })

  it('некоректний email відхиляється', async () => {
    const { sid } = await make()
    await expectCode(inviteByEmail(deps, owner, { sid, email: 'не-пошта', nick: 'Х' }), 'invalid-argument')
  })
})

describe('обслуговування', () => {
  it('прибирає прострочені QR, не чіпає чинні й безстрокові', async () => {
    const { sid } = await make(['Марія'])
    const named = (await society(sid)).slots.find((s) => s.status === 'named')!
    await createSocietyQr(deps, owner, { sid })
    await createSlotInvite(deps, owner, { sid, key: named.key })
    deps.clock.t += 5 * 60_000
    await createSocietyQr(deps, owner, { sid })
    expect(await purgeExpiredInvites(deps)).toBe(0)
    deps.clock.t += 6 * 60_000
    // Перший QR прострочено (10 хв), другий ще діє.
    expect(await purgeExpiredInvites(deps)).toBe(1)
    const left = await readAll<SocietyInviteDoc>('societyInvites')
    expect(left.map((i) => i.kind).sort()).toEqual(['qr', 'slot'])
  })
})
