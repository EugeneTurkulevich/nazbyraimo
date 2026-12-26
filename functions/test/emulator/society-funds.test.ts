import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_SOCIETY_FUNDS, fromKyiv, kyivParts, type FundraiserDoc, type JournalDoc, type MemberDoc, type MembershipDoc, type SocietyDoc } from '@zbyraika/shared'
import type { Actor } from '../../src/core'
import { adminDeleteFundraiser, deleteFundraiser, previewDeletion, purgeFundraiser, restoreFundraiser } from '../../src/deletion'
import { createFundraiser, updateFundraiser } from '../../src/fundraisers'
import { assignMember, claimReceipt, removeMembership, revokeMember } from '../../src/members'
import { addPayment } from '../../src/payments'
import {
  addSocietyNames,
  attachFundraiser,
  createSociety,
  createSocietyQr,
  detachFundraiser,
  joinSociety,
  leaveSociety,
  removeSocietySlot,
  setSocietyNick,
} from '../../src/societies'
import { T0, clearDb, fundraiserInput, makeDeps, member, owner, read, readAll, readFundraiser, readView, stranger, superAdmin, type TestDeps } from './helpers'

const DAY = 86_400_000
let deps: TestDeps

beforeEach(async () => {
  await clearDb()
  deps = makeDeps()
})

async function expectCode(promise: Promise<unknown>, expected: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error, `очікувалась помилка ${expected}`).not.toBeNull()
  expect((error as { code?: string }).code).toBe(expected)
}

const olya: Actor = { uid: 'olya', displayName: 'Оля' }
const ivan: Actor = { uid: 'ivan', displayName: 'Іван' }

const society = async (sid: string) => (await read<SocietyDoc>(`societies/${sid}`)) as SocietyDoc
const fund = async (fid: string) => (await readFundraiser(fid)) as FundraiserDoc
const memberDoc = (fid: string, uid: string) => read<MemberDoc>(`fundraisers/${fid}/members/${uid}`)
const mark = (uid: string, fid: string) => read<MembershipDoc>(`users/${uid}/memberships/${fid}`)
const items = async (fid: string) => {
  const f = await fund(fid)
  return f.audience?.kind === 'list' ? f.audience.items : []
}

/** Вступ через QR із заданим ніком. */
async function join(sid: string, actor: Actor, nick: string, from: Actor = owner) {
  const qr = await createSocietyQr(deps, from, { sid })
  return joinSociety(deps, actor, { token: qr.token, nick })
}

/** Товариство власника з Олею як учасницею й одним іменем. */
async function setup() {
  const { sid, key } = await createSociety(deps, owner, { title: 'Будинок', nick: 'Власник', names: ['Марія'] })
  const joined = await join(sid, olya, 'Оля')
  return { sid, ownerKey: key, olyaKey: joined.key }
}

const create = async (sid: string, extra: Record<string, unknown> = {}) =>
  (await createFundraiser(deps, owner, fundraiserInput({ societyId: sid, ...extra }))).fid

describe('збір на товариство', () => {
  it('створення: склад збору - позиції товариства, учасники отримують доступ і привʼязку до своєї позиції', async () => {
    const { sid, ownerKey, olyaKey } = await setup()
    const fid = await create(sid)
    const f = await fund(fid)
    const soc = await society(sid)

    expect(f.societyId).toBe(sid)
    expect(soc.attachments).toEqual([{ kind: 'fundraiser', id: fid }])
    expect(f.audience).toEqual({ label: 'учасник', kind: 'list', items: soc.slots.map((s) => ({ key: s.key, name: s.nick })) })
    expect(f.audience?.kind === 'list' && f.audience.items.map((i) => i.name)).toEqual(['Власник', 'Марія', 'Оля'])

    // Оля: учасник збору без чека, привʼязана до своєї позиції; відмітка «через товариство».
    expect(await memberDoc(fid, olya.uid)).toMatchObject({ ownerUid: owner.uid, displayName: 'Оля', participant: { key: olyaKey, name: 'Оля' }, viaPaymentId: null, viaSociety: sid })
    expect(await mark(olya.uid, fid)).toMatchObject({ fid, title: 'Ремонт даху', source: 'society', viaSociety: sid, participant: { key: olyaKey, name: 'Оля' } })
    // Власник збору учасником не стає; без акаунта (імʼя) - немає документів.
    expect(await memberDoc(fid, owner.uid)).toBeUndefined()
    expect((await readAll<MemberDoc>(`fundraisers/${fid}/members`)).map((m) => m.uid)).toEqual(['olya'])
    expect(ownerKey).toBeTruthy()
    // Проєкція для учасників показує склад.
    expect(await readView(fid, 'participants')).toBeTruthy()
  })

  it('створити збір на товариство може лише його учасник', async () => {
    const { sid } = await setup()
    await expectCode(createFundraiser(deps, stranger, fundraiserInput({ societyId: sid })), 'not-found')
    await expectCode(createFundraiser(deps, stranger, fundraiserInput({ societyId: 'zzz' })), 'invalid-argument')
    expect(await readAll('fundraisers')).toHaveLength(0)
    // Звичайні збори без товариства - як і раніше.
    const plain = (await createFundraiser(deps, stranger, fundraiserInput())).fid
    expect((await fund(plain)).societyId ?? null).toBeNull()
  })

  it('ліміт зборів на одне товариство', async () => {
    const { sid } = await setup()
    for (let i = 0; i < MAX_SOCIETY_FUNDS; i++) await create(sid, { title: `Збір ${i}` })
    await expectCode(createFundraiser(deps, owner, fundraiserInput({ societyId: sid })), 'failed-precondition')
  })

  it('живе оновлення: новий учасник, нове імʼя, зміна ніка й вихід одразу в усіх зборах товариства', async () => {
    const { sid, olyaKey } = await setup()
    const first = await create(sid, { title: 'Перший' })
    const second = await create(sid, { title: 'Другий' })

    // Новий учасник за QR.
    const joined = await join(sid, ivan, 'Іван')
    for (const fid of [first, second]) {
      expect((await items(fid)).map((i) => i.name)).toEqual(['Власник', 'Марія', 'Оля', 'Іван'])
      expect(await memberDoc(fid, ivan.uid)).toMatchObject({ participant: { key: joined.key, name: 'Іван' }, viaSociety: sid })
      expect(await mark(ivan.uid, fid)).toMatchObject({ source: 'society' })
    }

    // Нове імʼя без акаунта: у складі збору, але без документів учасника.
    const { keys } = await addSocietyNames(deps, owner, { sid, names: ['Тарас'] })
    for (const fid of [first, second]) expect((await items(fid)).find((i) => i.key === keys[0])).toEqual({ key: keys[0], name: 'Тарас' })

    // Зміна ніка: імʼя в складі, привʼязка й відмітка.
    await setSocietyNick(deps, olya, { sid, nick: 'Олена' })
    for (const fid of [first, second]) {
      expect((await items(fid)).find((i) => i.key === olyaKey)?.name).toBe('Олена')
      expect(await memberDoc(fid, olya.uid)).toMatchObject({ displayName: 'Олена', participant: { key: olyaKey, name: 'Олена' } })
      expect(await mark(olya.uid, fid)).toMatchObject({ participant: { key: olyaKey, name: 'Олена' } })
    }

    // Видалення імені.
    await removeSocietySlot(deps, owner, { sid, key: keys[0] as string })
    for (const fid of [first, second]) expect((await items(fid)).some((i) => i.key === keys[0])).toBe(false)

    // Вихід: зникає зі складу майбутнього, доступ і відмітка прибираються, історія за ключем лишається.
    const payment = await addPayment(deps, owner, { fid: first, amount: 50_000, method: 'cash', donor: 'known', participantKey: olyaKey })
    expect(payment.pid).toBeTruthy()
    await leaveSociety(deps, olya, { sid })
    for (const fid of [first, second]) {
      expect((await items(fid)).some((i) => i.key === olyaKey)).toBe(false)
      expect(await memberDoc(fid, olya.uid)).toBeUndefined()
      expect(await mark(olya.uid, fid)).toBeUndefined()
    }
    expect((await fund(first)).totals.byKey[olyaKey]?.shown).toBe(50_000)
    // Журнал власника фіксує оновлення складу.
    const journal = await readAll<JournalDoc>(`fundraisers/${first}/journal`)
    expect(journal.filter((j) => j.action === 'fundraiser.society').length).toBeGreaterThanOrEqual(3)
  })

  it('учасник, що вже приєднався за чеком, лишається учасником і після виходу з товариства', async () => {
    const { sid, olyaKey } = await setup()
    const fid = (await createFundraiser(deps, owner, fundraiserInput())).fid
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash' })
    await claimReceipt(deps, olya, { code: receiptCode })
    await attachFundraiser(deps, owner, { sid, fid })

    // Існуючий доступ за чеком не перезаписується.
    expect((await memberDoc(fid, olya.uid))?.viaSociety).toBeUndefined()
    expect(await memberDoc(fid, olya.uid)).toBeTruthy()
    expect((await mark(olya.uid, fid))?.source).toBe('joined')
    await leaveSociety(deps, olya, { sid })
    expect(await memberDoc(fid, olya.uid)).toBeTruthy()
    expect((await mark(olya.uid, fid))?.source).toBe('joined')
    expect(olyaKey).toBeTruthy()
  })

  it('автодоступ учасників не лишає «серйозності» збору: порожній збір на товаристві видаляється одразу', async () => {
    const { sid } = await setup()
    const fid = await create(sid)
    const preview = await previewDeletion(deps, owner, { fid })
    expect(preview).toMatchObject({ level: 'empty', canDelete: true })
  })
})

describe('періодичний збір на товаристві', () => {
  const anchor = fromKyiv({ ...kyivParts(T0), d: 1, h: 0, mi: 0, s: 0 })
  const schedule = { period: { kind: 'month' }, anchor, until: null, amounts: [{ from: 0, amount: 100_000 }] }

  it('новий учасник платить з поточного періоду, вийшлий втрачає умови', async () => {
    const { sid, olyaKey } = await setup()
    const fid = await create(sid, { recurring: schedule })
    expect((await fund(fid)).recurring?.members).toEqual({})
    deps.clock.t = anchor + 70 * DAY // період №2
    const joined = await join(sid, ivan, 'Іван')
    expect((await fund(fid)).recurring?.members[joined.key]).toEqual({ since: 2 })
    await leaveSociety(deps, olya, { sid })
    expect((await fund(fid)).recurring?.members[olyaKey]).toBeUndefined()
  })
})

describe('призначення й відвʼязування', () => {
  it('наявний порожній збір можна призначити, склад береться з товариства', async () => {
    const { sid } = await setup()
    const fid = (await createFundraiser(deps, owner, fundraiserInput({ audience: { kind: 'list', label: 'сусід', items: [{ name: 'Хтось' }] } }))).fid
    await attachFundraiser(deps, owner, { sid, fid })
    const f = await fund(fid)
    expect(f.societyId).toBe(sid)
    expect(f.audience).toMatchObject({ label: 'сусід', kind: 'list' })
    expect((await items(fid)).map((i) => i.name)).toEqual(['Власник', 'Марія', 'Оля'])
    expect(await memberDoc(fid, olya.uid)).toMatchObject({ viaSociety: sid })
    expect((await society(sid)).attachments).toEqual([{ kind: 'fundraiser', id: fid }])
  })

  it('не призначається: чужий збір, не учасник товариства, збір із внесками за позиціями, уже призначений', async () => {
    const { sid } = await setup()
    const fid = (await createFundraiser(deps, owner, fundraiserInput({ audience: { kind: 'list', label: 'сусід', items: [{ name: 'Хтось' }] } }))).fid
    await expectCode(attachFundraiser(deps, stranger, { sid, fid }), 'not-found')
    const other = (await createFundraiser(deps, olya, fundraiserInput())).fid
    await expectCode(attachFundraiser(deps, owner, { sid, fid: other }), 'permission-denied')
    const key = (await items(fid))[0]?.key as string
    await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash', donor: 'known', participantKey: key })
    await expectCode(attachFundraiser(deps, owner, { sid, fid }), 'failed-precondition')
    // Анонімні внески не заважають.
    const clean = (await createFundraiser(deps, owner, fundraiserInput())).fid
    await addPayment(deps, owner, { fid: clean, amount: 10_000, method: 'cash', donor: 'unknown' })
    await attachFundraiser(deps, owner, { sid, fid: clean })
    await expectCode(attachFundraiser(deps, owner, { sid, fid: clean }), 'failed-precondition')
  })

  it('один збір - одне товариство', async () => {
    const { sid } = await setup()
    const second = (await createSociety(deps, owner, { title: 'Клуб' })).sid
    const fid = await create(sid)
    await expectCode(attachFundraiser(deps, owner, { sid: second, fid }), 'failed-precondition')
  })

  it('відвʼязування: звичайний список із тими самими ключами, автодоступ зникає', async () => {
    const { sid, olyaKey } = await setup()
    const fid = await create(sid)
    const before = await items(fid)
    await detachFundraiser(deps, owner, { fid })
    const f = await fund(fid)
    expect(f.societyId ?? null).toBeNull()
    expect(await items(fid)).toEqual(before)
    expect((await society(sid)).attachments).toEqual([])
    expect(await memberDoc(fid, olya.uid)).toBeUndefined()
    expect(await mark(olya.uid, fid)).toBeUndefined()
    // Тепер склад редагується вручну, а товариство збір не чіпає.
    await updateFundraiser(deps, owner, { fid, patch: { audience: { kind: 'list', label: 'учасник', items: before.map((i) => ({ key: i.key, name: i.name })) } } })
    await addSocietyNames(deps, owner, { sid, names: ['Нова'] })
    expect((await items(fid)).some((i) => i.name === 'Нова')).toBe(false)
    expect(olyaKey).toBeTruthy()
    // Повторне відвʼязування - без помилки.
    await detachFundraiser(deps, owner, { fid })
  })

  it('відвʼязати може лише власник збору, у тому числі вийшовши з товариства', async () => {
    const { sid } = await setup()
    const fid = await create(sid)
    await expectCode(detachFundraiser(deps, olya, { fid }), 'permission-denied')
    await leaveSociety(deps, owner, { sid })
    await detachFundraiser(deps, owner, { fid })
    expect((await fund(fid)).societyId ?? null).toBeNull()
  })

  it('самоліквідація товариства відвʼязує його збори: список лишається звичайним', async () => {
    const { sid } = await setup()
    const fid = await create(sid)
    const names = (await items(fid)).map((i) => i.name)
    await leaveSociety(deps, olya, { sid })
    expect(await leaveSociety(deps, owner, { sid })).toEqual({ dissolved: true })
    expect(await read(`societies/${sid}`)).toBeUndefined()
    const f = await fund(fid)
    expect(f.societyId ?? null).toBeNull()
    expect(await items(fid)).toBeTruthy()
    expect(names.length).toBeGreaterThan(0)
    expect(await memberDoc(fid, olya.uid)).toBeUndefined()
  })
})

describe('охоронні перевірки склад-через-товариство', () => {
  it('склад збору вручну не редагується; учасника через товариство не відкликати, не перепривʼязати, самому не покинути збір', async () => {
    const { sid } = await setup()
    const fid = await create(sid)
    await expectCode(updateFundraiser(deps, owner, { fid, patch: { audience: { kind: 'list', label: 'х', items: [{ name: 'Новий' }] } } }), 'failed-precondition')
    await expectCode(revokeMember(deps, owner, { fid, uid: olya.uid }), 'failed-precondition')
    await expectCode(assignMember(deps, owner, { fid, uid: olya.uid, participantName: 'Х' }), 'failed-precondition')
    await expectCode(removeMembership(deps, olya, { fid }), 'failed-precondition')
    expect(await memberDoc(fid, olya.uid)).toBeTruthy()
    // Інші налаштування збору редагуються як звичайно.
    await updateFundraiser(deps, owner, { fid, patch: { title: 'Нова назва' } })
    expect((await fund(fid)).title).toBe('Нова назва')
  })

  it('відкликаний раніше акаунт не отримує доступ автоматично', async () => {
    const { sid } = await setup()
    const fid = (await createFundraiser(deps, owner, fundraiserInput())).fid
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash' })
    await claimReceipt(deps, olya, { code: receiptCode })
    await revokeMember(deps, owner, { fid, uid: olya.uid })
    await attachFundraiser(deps, owner, { sid, fid })
    expect(await memberDoc(fid, olya.uid)).toBeUndefined()
    expect((await items(fid)).some((i) => i.name === 'Оля')).toBe(true)
  })
})

describe('кошик, відновлення, стирання', () => {
  it('у кошику склад не синхронізується, після відновлення звіряється зі свіжим складом товариства', async () => {
    const { sid, olyaKey } = await setup()
    const fid = await create(sid)
    await deleteFundraiser(deps, owner, { fid })
    expect((await fund(fid)).status).toBe('deleted')

    // Поки збір у кошику: Оля виходить, Іван вступає, Марія змінює ім'я не змінюється.
    await leaveSociety(deps, olya, { sid })
    const joined = await join(sid, ivan, 'Іван')
    const trashed = await items(fid)
    expect(trashed.some((i) => i.key === joined.key)).toBe(false)
    expect(trashed.some((i) => i.key === olyaKey)).toBe(true)

    await restoreFundraiser(deps, owner, { fid })
    const f = await fund(fid)
    expect(f.status).toBe('active')
    expect((await items(fid)).some((i) => i.key === joined.key)).toBe(true)
    expect((await items(fid)).some((i) => i.key === olyaKey)).toBe(false)
    expect(await memberDoc(fid, ivan.uid)).toMatchObject({ viaSociety: sid })
    expect(await memberDoc(fid, olya.uid)).toBeUndefined()
    expect(await mark(olya.uid, fid)).toBeUndefined()
  })

  it('відновлення, коли товариства вже немає: збір стає звичайним', async () => {
    const { sid } = await setup()
    const fid = await create(sid)
    await deleteFundraiser(deps, owner, { fid })
    await leaveSociety(deps, olya, { sid })
    await leaveSociety(deps, owner, { sid })
    // Збір у кошику відвʼязано при самоліквідації.
    expect((await fund(fid)).societyId ?? null).toBeNull()
    await restoreFundraiser(deps, owner, { fid })
    expect((await fund(fid)).status).toBe('active')
  })

  it('остаточне стирання прибирає збір зі списку зборів товариства', async () => {
    const { sid } = await setup()
    const fid = await create(sid)
    const other = await create(sid, { title: 'Інший' })
    await adminDeleteFundraiser(deps, superAdmin, { fid, reason: 'тест' })
    deps.clock.t += 31 * DAY
    expect(await purgeFundraiser(deps, fid)).toBe(true)
    expect((await society(sid)).attachments).toEqual([{ kind: 'fundraiser', id: other }])
    expect(await mark(olya.uid, fid)).toBeUndefined()
    expect(await mark(olya.uid, other)).toBeTruthy()
  })
})

describe('учасник-власник товариства виходить, збір лишається', () => {
  it('збір лишається привʼязаним до товариства (рішення власника збору)', async () => {
    const { sid } = await setup()
    const fid = await create(sid)
    await leaveSociety(deps, owner, { sid })
    expect((await fund(fid)).societyId).toBe(sid)
    // Склад збору далі живий: нова людина з'являється в ньому.
    const joined = await join(sid, ivan, 'Іван', olya)
    expect((await items(fid)).some((i) => i.key === joined.key)).toBe(true)
    // Колишній учасник-власник у зборі не з'являється як member-документ (власник збору).
    expect(await memberDoc(fid, owner.uid)).toBeUndefined()
    expect(member.uid).toBeTruthy()
  })
})
