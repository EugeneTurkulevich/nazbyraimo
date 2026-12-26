import { beforeEach, describe, expect, it } from 'vitest'
import { REPEAT_PAYMENT_REASON, type ContributionDoc, type FundraiserDoc, type JournalDoc, type PaymentDoc, type ReceiptLinkDoc } from '@zbyraika/shared'
import { addContribution, rejectContribution } from '../../src/contributions'
import { createFundraiser, setFundraiserStatus } from '../../src/fundraisers'
import { claimReceipt } from '../../src/members'
import { blockFundraiser } from '../../src/moderation'
import { addPayment, rejectPayment, updatePayment } from '../../src/payments'
import { T0, clearDb, fundraiserInput, makeDeps, member, owner, read, readAll, readFundraiser, stranger, superAdmin, type TestDeps } from './helpers'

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
  return error as { code: string; message: string; details?: Record<string, unknown> }
}

const create = async (extra: Record<string, unknown> = {}) => (await createFundraiser(deps, owner, fundraiserInput(extra))).fid
const fund = async (fid: string) => (await readFundraiser(fid)) as FundraiserDoc
const payments = (fid: string) => readAll<PaymentDoc>(`fundraisers/${fid}/payments`)
const journal = (fid: string) => readAll<JournalDoc>(`fundraisers/${fid}/journal`)

/** Одна людина з тим самим ключем у двох зборах: так працює збережений список людей. */
const team = { kind: 'list', label: 'колега', items: [{ key: 'pshared00001', name: 'Оля' }, { key: 'pshared00002', name: 'Іван' }] }

async function twoFundraisers(extra: Record<string, unknown> = {}) {
  const a = await create({ title: 'Кава', audience: team, ...extra })
  const b = await create({ title: 'Торт', audience: team, ...extra })
  return { a, b }
}

describe('внесок на кілька зборів', () => {
  it('розкладає внесок на платежі, дає один чек з повною сумою й записує обгортку', async () => {
    const { a, b } = await twoFundraisers()
    const result = await addContribution(deps, owner, {
      method: 'cash',
      donor: 'known',
      parts: [
        { fid: a, amount: 60_000, participantKey: 'pshared00001' },
        { fid: b, amount: 40_000, participantKey: 'pshared00001' },
      ],
      note: 'за жовтень',
    })

    expect(result.receiptCode).toMatch(/^2[a-z0-9]{12}$/)
    expect((await fund(a)).totals).toMatchObject({ collected: 60_000, paymentsCount: 1, byKey: { pshared00001: { name: 'Оля', shown: 60_000 } } })
    expect((await fund(b)).totals).toMatchObject({ collected: 40_000, byKey: { pshared00001: { shown: 40_000 } } })

    const [pa] = await payments(a)
    expect(pa).toMatchObject({ contributionId: result.id, receiptCode: result.receiptCode, state: 'confirmed', donor: 'known', note: 'за жовтень' })
    expect(pa?.participant?.key).toBe('pshared00001')

    const contribution = (await read<ContributionDoc>(`contributions/${result.id}`)) as ContributionDoc
    expect(contribution).toMatchObject({ ownerUid: owner.uid, state: 'confirmed', amount: 100_000, method: 'cash', donor: 'known', name: 'Оля', receiptCode: result.receiptCode })
    expect(contribution.parts.map((p) => [p.fid, p.amount, p.title])).toEqual([
      [a, 60_000, 'Кава'],
      [b, 40_000, 'Торт'],
    ])

    expect(await read(`receipts/${result.receiptCode}`)).toMatchObject({ amount: 100_000 })
    const link = (await read<ReceiptLinkDoc>(`receiptLinks/${result.receiptCode}`)) as ReceiptLinkDoc
    expect(link.contributionId).toBe(result.id)
    expect(link.parts?.map((p) => p.fid)).toEqual([a, b])

    const entry = (await journal(a)).find((j) => j.action === 'payment.add')
    expect(entry?.details).toMatchObject({ contributionId: result.id, contributionAmount: 100_000, amount: 60_000 })
  })

  it('картка збору в проєкції оновлюється, а публічна сума кожного збору - лише його частина', async () => {
    const { a, b } = await twoFundraisers()
    await addContribution(deps, owner, {
      method: 'noncash',
      donor: 'unknown',
      parts: [
        { fid: a, amount: 30_000 },
        { fid: b, amount: 20_000 },
      ],
    })
    expect((await read<{ collected: number }>(`fundraisers/${a}/views/public`))?.collected).toBe(30_000)
    expect((await read<{ collected: number }>(`fundraisers/${b}/views/public`))?.collected).toBe(20_000)
  })

  it('невідомий донор: частини анонімні, нічиї борги не закриваються', async () => {
    const { a, b } = await twoFundraisers()
    await addContribution(deps, owner, {
      method: 'cash',
      donor: 'unknown',
      parts: [
        { fid: a, amount: 10_000 },
        { fid: b, amount: 10_000 },
      ],
    })
    for (const fid of [a, b]) {
      const totals = (await fund(fid)).totals
      expect(totals.anon).toBe(10_000)
      expect(totals.byKey).toEqual({})
    }
    expect((await payments(a))[0]?.participant).toBeNull()
  })

  it('вільні імена (без словника) беруться з частини', async () => {
    const a = await create({ title: 'А' })
    const b = await create({ title: 'Б' })
    await addContribution(deps, owner, {
      method: 'cash',
      donor: 'known',
      parts: [
        { fid: a, amount: 5_000, participantName: 'Світлана' },
        { fid: b, amount: 5_000, participantName: 'Світлана' },
      ],
    })
    expect((await payments(a))[0]?.participant?.name).toBe('Світлана')
    await expectCode(
      addContribution(deps, owner, {
        method: 'cash',
        donor: 'known',
        parts: [
          { fid: a, amount: 5_000 },
          { fid: b, amount: 5_000, participantName: 'Світлана' },
        ],
        confirmRepeat: true,
      }),
      'invalid-argument',
    )
  })

  it('помилка однієї частини скасовує все й називає збір', async () => {
    const { a, b } = await twoFundraisers()
    const noCash = await create({ title: 'Лише картка', audience: team, methods: { cash: false, noncash: true } })
    const error = await expectCode(
      addContribution(deps, owner, {
        method: 'cash',
        donor: 'known',
        parts: [
          { fid: a, amount: 10_000, participantKey: 'pshared00001' },
          { fid: noCash, amount: 10_000, participantKey: 'pshared00001' },
          { fid: b, amount: 10_000, participantKey: 'pshared00001' },
        ],
      }),
      'failed-precondition',
    )
    expect(error.message).toContain('Лише картка')
    expect((await fund(a)).totals.collected).toBe(0)
    expect(await payments(a)).toEqual([])
    expect(await readAll('contributions')).toEqual([])
    expect(await readAll('receipts')).toEqual([])
  })

  it('чужі, завершені й неіснуючі збори відхиляються; частин має бути від 2 до 10 без повторів', async () => {
    const { a, b } = await twoFundraisers()
    const foreign = (await createFundraiser(deps, stranger, fundraiserInput({ title: 'Чужий' }))).fid
    const parts = (...fids: string[]) => fids.map((fid) => ({ fid, amount: 1_000 }))
    const base = { method: 'cash', donor: 'unknown' }

    await expectCode(addContribution(deps, owner, { ...base, parts: parts(a, foreign) }), 'permission-denied')
    await expectCode(addContribution(deps, owner, { ...base, parts: parts(a, '0nonexistent1') }), 'not-found')
    await expectCode(addContribution(deps, owner, { ...base, parts: parts(a) }), 'invalid-argument')
    await expectCode(addContribution(deps, owner, { ...base, parts: parts(a, a) }), 'invalid-argument')
    await expectCode(addContribution(deps, owner, { ...base, parts: parts(a, 'a/b') }), 'invalid-argument')
    const many = Array.from({ length: 11 }, (_, i) => `0aaaaaaaaaa${String(i).padStart(2, '0')}`)
    await expectCode(addContribution(deps, owner, { ...base, parts: parts(...many) }), 'invalid-argument')

    await setFundraiserStatus(deps, owner, { fid: b, status: 'completed' })
    await expectCode(addContribution(deps, owner, { ...base, parts: parts(a, b) }), 'failed-precondition')
    expect((await fund(a)).totals.collected).toBe(0)
    await expectCode(addContribution(deps, owner, { ...base, parts: [{ fid: a, amount: 0 }, { fid: many[0] as string, amount: 5 }] }), 'invalid-argument')
  })

  it('дата в майбутньому відхиляється, минула дата потрапляє в усі частини', async () => {
    const { a, b } = await twoFundraisers()
    const parts = [
      { fid: a, amount: 1_000 },
      { fid: b, amount: 1_000 },
    ]
    await expectCode(addContribution(deps, owner, { method: 'cash', parts, paidAt: T0 + 3 * 86_400_000 }), 'invalid-argument')
    const paidAt = T0 - 5 * 86_400_000
    await addContribution(deps, owner, { method: 'cash', parts, paidAt })
    expect((await payments(a))[0]?.paidAt).toBe(paidAt)
    expect((await payments(b))[0]?.paidAt).toBe(paidAt)
  })

  it('у періодичних зборах приховані внески заборонені й у розподілі', async () => {
    const recurring = { period: { kind: 'month' }, anchor: T0 - 40 * 86_400_000, amounts: [{ from: 0, amount: 50_000 }] }
    const a = await create({ title: 'А', audience: team, recurring })
    const b = await create({ title: 'Б', audience: team })
    await expectCode(
      addContribution(deps, owner, {
        method: 'cash',
        donor: 'hidden',
        parts: [
          { fid: a, amount: 1_000, participantKey: 'pshared00001' },
          { fid: b, amount: 1_000, participantKey: 'pshared00001' },
        ],
      }),
      'failed-precondition',
    )
    expect(await readAll('contributions')).toEqual([])
  })

  describe('повторний внесок', () => {
    it('одне підтвердження на весь внесок, у відповіді - усі збори; з підтвердженням проходить', async () => {
      const { a, b } = await twoFundraisers()
      await addPayment(deps, owner, { fid: a, amount: 1_000, method: 'cash', donor: 'known', participantKey: 'pshared00001' })
      await addPayment(deps, owner, { fid: b, amount: 1_000, method: 'cash', donor: 'known', participantKey: 'pshared00001' })
      const input = {
        method: 'cash',
        donor: 'known',
        parts: [
          { fid: a, amount: 5_000, participantKey: 'pshared00001' },
          { fid: b, amount: 5_000, participantKey: 'pshared00001' },
        ],
      }
      const error = await expectCode(addContribution(deps, owner, input), 'failed-precondition')
      expect(error.details).toMatchObject({ reason: REPEAT_PAYMENT_REASON, scope: 'collection', participantName: 'Оля' })
      expect((error.details?.repeats as unknown[]).length).toBe(2)
      expect((await fund(a)).totals.collected).toBe(1_000)

      const done = await addContribution(deps, owner, { ...input, confirmRepeat: true })
      expect((await fund(a)).totals.collected).toBe(6_000)
      expect((await fund(b)).totals.collected).toBe(6_000)
      const entry = (await journal(a)).find((j) => j.details.contributionId === done.id)
      expect(entry?.details.repeat).toBe(true)
    })

    it('перший внесок людини не перепитується, анонімний - теж', async () => {
      const { a, b } = await twoFundraisers()
      await addPayment(deps, owner, { fid: a, amount: 1_000, method: 'cash', donor: 'known', participantKey: 'pshared00002' })
      await addContribution(deps, owner, {
        method: 'cash',
        donor: 'known',
        parts: [
          { fid: a, amount: 5_000, participantKey: 'pshared00001' },
          { fid: b, amount: 5_000, participantKey: 'pshared00001' },
        ],
      })
      await addContribution(deps, owner, {
        method: 'cash',
        donor: 'unknown',
        parts: [
          { fid: a, amount: 5_000 },
          { fid: b, amount: 5_000 },
        ],
      })
      expect((await fund(a)).totals.collected).toBe(11_000)
    })

    it('для періодичного збору повтор рахується за період', async () => {
      const anchor = T0 - 40 * 86_400_000
      const recurring = { period: { kind: 'month' }, anchor, amounts: [{ from: 0, amount: 50_000 }] }
      const a = await create({ title: 'А', audience: team, recurring })
      const b = await create({ title: 'Б', audience: team })
      const input = (paidAt: number) => ({
        method: 'cash',
        donor: 'known',
        paidAt,
        parts: [
          { fid: a, amount: 5_000, participantKey: 'pshared00001' },
          { fid: b, amount: 5_000, participantKey: 'pshared00001' },
        ],
      })
      await addContribution(deps, owner, input(T0 - 35 * 86_400_000))
      // Інший період періодичного збору, але «Б» - звичайний збір, де внесок уже є.
      const error = await expectCode(addContribution(deps, owner, input(T0 - 2 * 86_400_000)), 'failed-precondition')
      expect((error.details?.repeats as { fid: string }[]).map((r) => r.fid)).toEqual([b])
    })
  })

  describe('автозакриття', () => {
    it('частина, що досягла цілі, закриває свій збір', async () => {
      const a = await create({ title: 'А', target: { amount: 10_000, mode: 'fixed', onReach: 'autoclose' } })
      const b = await create({ title: 'Б' })
      await addContribution(deps, owner, {
        method: 'cash',
        parts: [
          { fid: a, amount: 10_000 },
          { fid: b, amount: 1_000 },
        ],
      })
      expect((await fund(a)).status).toBe('completed')
      expect((await fund(b)).status).toBe('active')
    })
  })
})

describe('окрема частина внеску', () => {
  it('не відхиляється окремо, але нотатку й учасника можна змінити', async () => {
    const { a, b } = await twoFundraisers()
    const { id } = await addContribution(deps, owner, {
      method: 'cash',
      donor: 'known',
      parts: [
        { fid: a, amount: 5_000, participantKey: 'pshared00001' },
        { fid: b, amount: 5_000, participantKey: 'pshared00001' },
      ],
    })
    const part = (await payments(a))[0] as PaymentDoc
    const error = await expectCode(rejectPayment(deps, owner, { fid: a, pid: part.id }), 'failed-precondition')
    expect(error.message).toContain('внесок цілком')
    expect((await fund(a)).totals.collected).toBe(5_000)

    await updatePayment(deps, owner, { fid: a, pid: part.id, patch: { note: 'виправлено', participantKey: 'pshared00002' }, confirmRepeat: true })
    const after = (await payments(a))[0] as PaymentDoc
    expect(after).toMatchObject({ note: 'виправлено', contributionId: id })
    expect(after.participant?.key).toBe('pshared00002')
  })
})

describe('скасування внеску цілком', () => {
  async function made() {
    const { a, b } = await twoFundraisers()
    const result = await addContribution(deps, owner, {
      method: 'cash',
      donor: 'known',
      parts: [
        { fid: a, amount: 60_000, participantKey: 'pshared00001' },
        { fid: b, amount: 40_000, participantKey: 'pshared00001' },
      ],
    })
    return { a, b, ...result }
  }

  it('повертає підсумки всіх зборів, відхиляє частини й видаляє чек', async () => {
    const { a, b, id, receiptCode } = await made()
    await rejectContribution(deps, owner, { id })

    for (const fid of [a, b]) {
      const f = await fund(fid)
      expect(f.totals).toMatchObject({ collected: 0, paymentsCount: 0, byKey: {} })
      expect(f.recentPayments).toEqual([])
      expect((await payments(fid))[0]).toMatchObject({ state: 'rejected', receiptCode: null })
      expect((await journal(fid)).some((j) => j.action === 'payment.reject' && j.details.contributionId === id)).toBe(true)
    }
    expect(((await read<ContributionDoc>(`contributions/${id}`)) as ContributionDoc).state).toBe('rejected')
    expect(await read(`receipts/${receiptCode}`)).toBeUndefined()
    expect(await read(`receiptLinks/${receiptCode}`)).toBeUndefined()
    expect((await read<{ collected: number }>(`fundraisers/${a}/views/public`))?.collected).toBe(0)
  })

  it('повторне скасування нічого не ламає, чужий внесок скасувати не можна', async () => {
    const { a, id } = await made()
    await expectCode(rejectContribution(deps, stranger, { id }), 'permission-denied')
    await expectCode(rejectContribution(deps, superAdmin, { id }), 'permission-denied')
    await rejectContribution(deps, owner, { id })
    await rejectContribution(deps, owner, { id })
    expect((await fund(a)).totals.collected).toBe(0)
    await expectCode(rejectContribution(deps, owner, { id: 'nope' }), 'not-found')
  })

  it('після скасування чек більше не відкриває збори', async () => {
    const { id, receiptCode } = await made()
    await rejectContribution(deps, owner, { id })
    await expectCode(claimReceipt(deps, member, { code: receiptCode }), 'not-found')
  })
})

describe('один чек для кількох зборів', () => {
  it('приєднує акаунт до всіх зборів розподілу, повторний код нікого не дублює', async () => {
    const { a, b } = await twoFundraisers()
    const { receiptCode } = await addContribution(deps, owner, {
      method: 'cash',
      parts: [
        { fid: a, amount: 1_000 },
        { fid: b, amount: 1_000 },
      ],
    })
    const first = await claimReceipt(deps, member, { code: receiptCode })
    expect(first).toMatchObject({ fid: a, joined: true })
    expect(first.fids).toEqual([a, b])
    expect(await read(`fundraisers/${a}/members/${member.uid}`)).toMatchObject({ uid: member.uid, viaPaymentId: (await payments(a))[0]?.id })
    expect(await read(`fundraisers/${b}/members/${member.uid}`)).toBeTruthy()
    expect(await read(`users/${member.uid}/memberships/${b}`)).toBeTruthy()

    const again = await claimReceipt(deps, member, { code: receiptCode })
    expect(again.joined).toBe(false)
    expect(again.fids).toEqual([a, b])
    expect((await journal(a)).filter((j) => j.action === 'member.join')).toHaveLength(1)
  })

  it('заблокований збір пропускається, решта відкривається; якщо все недоступне - помилка', async () => {
    const { a, b } = await twoFundraisers()
    const { receiptCode } = await addContribution(deps, owner, {
      method: 'cash',
      parts: [
        { fid: a, amount: 1_000 },
        { fid: b, amount: 1_000 },
      ],
    })
    await blockFundraiser(deps, superAdmin, { fid: a, blocked: true, reason: 'тест' })
    const result = await claimReceipt(deps, member, { code: receiptCode })
    expect(result).toMatchObject({ fid: b, joined: true, fids: [b] })
    expect(await read(`fundraisers/${a}/members/${member.uid}`)).toBeUndefined()

    await blockFundraiser(deps, superAdmin, { fid: b, blocked: true, reason: 'тест' })
    await expectCode(claimReceipt(deps, stranger, { code: receiptCode }), 'failed-precondition')
  })

  it('звичайний чек одного платежу працює як раніше', async () => {
    const a = await create()
    const { receiptCode } = await addPayment(deps, owner, { fid: a, amount: 1_000, method: 'cash' })
    expect(await claimReceipt(deps, member, { code: receiptCode })).toEqual({ fid: a, joined: true, fids: [a], offer: null })
  })
})
