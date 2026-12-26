import { beforeEach, describe, expect, it } from 'vitest'
import type { MemberDoc, SocietyDoc } from '@zbyraika/shared'
import type { Actor } from '../../src/core'
import { createFundraiser } from '../../src/fundraisers'
import { claimReceipt } from '../../src/members'
import { addPayment } from '../../src/payments'
import { confirmByReceipt, createSociety, createSocietyQr, joinSociety } from '../../src/societies'
import { clearDb, fundraiserInput, makeDeps, owner, read, type TestDeps } from './helpers'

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

const zina: Actor = { uid: 'zina', displayName: 'Зіна' }
const ivan: Actor = { uid: 'ivan', displayName: 'Іван' }
const society = async (sid: string) => (await read<SocietyDoc>(`societies/${sid}`)) as SocietyDoc

/** Товариство з іменем «Марія» (ще без акаунта) і збір на нього. */
async function setup() {
  const { sid } = await createSociety(deps, owner, { title: 'Будинок', nick: 'Власник', names: ['Марія'] })
  const maria = (await society(sid)).slots.find((s) => s.nick === 'Марія')!
  const { fid } = await createFundraiser(deps, owner, fundraiserInput({ societyId: sid }))
  return { sid, fid, maria }
}

describe('підтвердження участі в товаристві за кодом чека', () => {
  it('код платежу, привʼязаного до імені, дає пропозицію; підтвердження займає позицію й привʼязує учасника збору', async () => {
    const { sid, fid, maria } = await setup()
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 20_000, method: 'cash', donor: 'known', participantKey: maria.key })

    const claim = await claimReceipt(deps, zina, { code: receiptCode })
    expect(claim).toMatchObject({ fid, joined: true, offer: { sid, title: 'Будинок', nick: 'Марія', key: maria.key } })
    // До підтвердження людина в складі лише імʼям, але до збору вже приєдналась як звичайно.
    expect((await society(sid)).memberUids).toEqual([owner.uid])
    const before = await read<MemberDoc>(`fundraisers/${fid}/members/${zina.uid}`)
    expect(before?.participant).toBeNull()
    expect(before?.viaSociety).toBeUndefined()

    const confirmed = await confirmByReceipt(deps, zina, { code: receiptCode })
    expect(confirmed).toEqual({ sid, key: maria.key })
    const after = await society(sid)
    expect(after.slots.find((s) => s.key === maria.key)).toMatchObject({ status: 'member', uid: zina.uid, nick: 'Марія' })
    expect(after.memberUids).toContain(zina.uid)
    expect(await read(`users/${zina.uid}/societies/${sid}`)).toMatchObject({ nick: 'Марія', key: maria.key })
    // Тепер відомо, чий це платіж: учасника збору привʼязано до своєї позиції, але приєднання за чеком лишилось.
    const member = await read<MemberDoc>(`fundraisers/${fid}/members/${zina.uid}`)
    expect(member?.participant).toEqual({ key: maria.key, name: 'Марія' })
    expect(member?.viaSociety).toBeUndefined()
    expect(member?.viaPaymentId).toBeTruthy()
  })

  it('перед підтвердженням видно лише назву товариства й нік; після вступу пропозиції немає', async () => {
    const { fid, maria } = await setup()
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 20_000, method: 'cash', donor: 'known', participantKey: maria.key })
    const claim = await claimReceipt(deps, zina, { code: receiptCode })
    expect(Object.keys(claim.offer ?? {}).sort()).toEqual(['key', 'nick', 'sid', 'title'])
    await confirmByReceipt(deps, zina, { code: receiptCode })
    expect((await claimReceipt(deps, zina, { code: receiptCode })).offer).toBeNull()
  })

  it('перший підтвердив - займає: інший з тим самим кодом отримує відмову', async () => {
    const { fid, maria } = await setup()
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 20_000, method: 'cash', donor: 'known', participantKey: maria.key })
    await confirmByReceipt(deps, zina, { code: receiptCode })
    expect((await claimReceipt(deps, ivan, { code: receiptCode })).offer).toBeNull()
    await expectCode(confirmByReceipt(deps, ivan, { code: receiptCode }), 'not-found')
  })

  it('нік можна змінити при підтвердженні; зайнятий нік відхиляється', async () => {
    const { sid, fid, maria } = await setup()
    const { receiptCode } = await addPayment(deps, owner, { fid, amount: 20_000, method: 'cash', donor: 'known', participantKey: maria.key })
    await expectCode(confirmByReceipt(deps, zina, { code: receiptCode, nick: 'власник' }), 'already-exists')
    await confirmByReceipt(deps, zina, { code: receiptCode, nick: 'Марічка' })
    expect((await society(sid)).slots.find((s) => s.key === maria.key)?.nick).toBe('Марічка')
  })

  it('пропозиції немає: платіж без привʼязки, до підтвердженої позиції, у звичайному зборі; учаснику товариства теж', async () => {
    const { sid, fid, maria } = await setup()
    const anonymous = await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash', donor: 'unknown' })
    expect((await claimReceipt(deps, zina, { code: anonymous.receiptCode })).offer).toBeNull()
    await expectCode(confirmByReceipt(deps, zina, { code: anonymous.receiptCode }), 'not-found')

    const ownerKey = (await society(sid)).slots.find((s) => s.uid === owner.uid)!.key
    const confirmedSlot = await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash', donor: 'known', participantKey: ownerKey })
    expect((await claimReceipt(deps, zina, { code: confirmedSlot.receiptCode })).offer).toBeNull()

    const plain = (await createFundraiserPlain()).fid
    const plainPayment = await addPayment(deps, owner, { fid: plain, amount: 10_000, method: 'cash', donor: 'known', participantName: 'Хтось' })
    expect((await claimReceipt(deps, zina, { code: plainPayment.receiptCode })).offer).toBeNull()

    // Учасник товариства (уже в складі) нової пропозиції не отримує.
    const qr = await createSocietyQr(deps, owner, { sid })
    await joinSociety(deps, ivan, { token: qr.token, nick: 'Іван' })
    const forMaria = await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash', donor: 'known', participantKey: maria.key })
    expect((await claimReceipt(deps, ivan, { code: forMaria.receiptCode })).offer).toBeNull()
    await expectCode(confirmByReceipt(deps, ivan, { code: forMaria.receiptCode }), 'failed-precondition')
  })

  it('невірні й чужі коди лімітуються як невдалі спроби', async () => {
    await expectCode(confirmByReceipt(deps, zina, { code: 'login' }), 'not-found')
    await expectCode(confirmByReceipt(deps, zina, { code: '2zzzzzzzzzzzz' }), 'not-found')
    for (let i = 0; i < 8; i++) await expectCode(confirmByReceipt(deps, zina, { code: '2zzzzzzzzzzzz' }), 'not-found')
    await expectCode(confirmByReceipt(deps, zina, { code: '2zzzzzzzzzzzz' }), 'resource-exhausted')
  })
})

const createFundraiserPlain = () => createFundraiser(deps, owner, fundraiserInput())
