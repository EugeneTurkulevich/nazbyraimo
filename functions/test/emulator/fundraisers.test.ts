import { beforeEach, describe, expect, it } from 'vitest'
import { fromKyiv, kyivParts, type ExpenseDoc, type FundraiserDoc, type JournalDoc, type PaymentDoc } from '@zbyraika/shared'
import { addExpense, rejectExpense } from '../../src/expenses'
import { createFundraiser, recomputeFundraiser, setFundraiserStatus, setParticipantTerms, updateFundraiser } from '../../src/fundraisers'
import { addPayment, rejectPayment, updatePayment } from '../../src/payments'
import { db } from '../../src/admin'
import {
  T0,
  clearDb,
  fundraiserInput,
  makeDeps,
  owner,
  read,
  readAll,
  readFundraiser,
  readView,
  stranger,
  type TestDeps,
} from './helpers'

let deps: TestDeps

beforeEach(async () => {
  await clearDb()
  deps = makeDeps()
})

const create = async (extra: Record<string, unknown> = {}) => (await createFundraiser(deps, owner, fundraiserInput(extra))).fid
const flats = { kind: 'range', label: 'квартира', min: 1, max: 10 }
const code = (error: unknown) => (error as { code?: string }).code

async function expectCode(promise: Promise<unknown>, expected: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error, `очікувалась помилка ${expected}`).not.toBeNull()
  expect(code(error)).toBe(expected)
}

describe('створення збору', () => {
  it('створює адмін-документ, обидві проєкції та запис у журналі', async () => {
    const fid = await create()
    expect(fid).toMatch(/^0[a-z0-9]{12}$/)
    const f = await readFundraiser(fid)
    expect(f).toMatchObject({ ownerUid: 'owner', status: 'active', title: 'Ремонт даху' })
    expect((await readView(fid, 'public'))?.collected).toBe(0)
    expect((await readView(fid, 'participants'))?.ownerUid).toBe('owner')
    const journal = await readAll<JournalDoc>(`fundraisers/${fid}/journal`)
    expect(journal.map((j) => j.action)).toEqual(['fundraiser.create'])
  })

  it('відхиляє некоректні дані', async () => {
    await expectCode(createFundraiser(deps, owner, { title: '', target: { amount: 1, mode: 'fixed', onReach: 'continue' } }), 'invalid-argument')
    await expectCode(createFundraiser(deps, owner, fundraiserInput({ deadlineAt: T0 - 10 * 86_400_000 })), 'invalid-argument')
    await expectCode(createFundraiser(deps, owner, fundraiserInput({ coverUrl: 'http://x.com/a.png' })), 'invalid-argument')
  })

  it('обмежує частоту створення (30 на годину)', async () => {
    for (let i = 0; i < 30; i++) await create()
    await expectCode(create(), 'resource-exhausted')
  })
})

describe('платежі', () => {
  it('відомий платіж: підсумки, проєкції, чек, журнал', async () => {
    const fid = await create({ audience: flats })
    const { pid, receiptCode } = await addPayment(deps, owner, { fid, amount: 150_000, method: 'cash', donor: 'known', participantKey: '5' })

    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.totals.collected).toBe(150_000)
    expect(f.totals.byKey['5']).toEqual({ name: 'квартира 5', shown: 150_000, hidden: 0 })
    expect(f.recentPayments.map((p) => p.id)).toEqual([pid])

    expect((await readView(fid, 'public'))?.collected).toBe(150_000)
    const part = await readView(fid, 'participants')
    expect(part?.contributors).toEqual([{ key: '5', name: 'квартира 5', sum: 150_000 }])

    expect(await read(`receipts/${receiptCode}`)).toEqual({ amount: 150_000, createdAt: T0 })
    expect(await read(`receiptLinks/${receiptCode}`)).toMatchObject({ fid, pid })
    expect(receiptCode).toMatch(/^2[a-z0-9]{12}$/)
    const journal = await readAll<JournalDoc>(`fundraisers/${fid}/journal`)
    expect(journal.map((j) => j.action).sort()).toEqual(['fundraiser.create', 'payment.add'])
  })

  it('«відомо, але не показувати»: сума враховується, імʼя ніде не показується', async () => {
    const fid = await create({ audience: flats })
    await addPayment(deps, owner, { fid, amount: 150_000, method: 'cash', donor: 'known', participantKey: '5' })
    await addPayment(deps, owner, { fid, amount: 50_000, method: 'noncash', donor: 'hidden', participantKey: '6' })
    await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash', donor: 'unknown' })

    const pub = await readView(fid, 'public')
    const part = await readView(fid, 'participants')
    expect(pub?.collected).toBe(210_000)
    expect(part?.contributors?.map((c) => c.key)).toEqual(['5'])
    expect(part?.anonSum).toBe(60_000)
    expect(JSON.stringify(part)).not.toContain('квартира 6')
    expect(JSON.stringify(pub)).not.toContain('квартира 6')
  })

  it('валідує учасника, суму й дозволені способи', async () => {
    const fid = await create({ audience: flats, methods: { cash: true, noncash: false } })
    const base = { fid, amount: 1000, method: 'cash' as const }
    await expectCode(addPayment(deps, owner, { ...base, donor: 'known' }), 'invalid-argument')
    await expectCode(addPayment(deps, owner, { ...base, donor: 'known', participantKey: '11' }), 'invalid-argument')
    await expectCode(addPayment(deps, owner, { ...base, amount: 0 }), 'invalid-argument')
    await expectCode(addPayment(deps, owner, { ...base, amount: 10.5 }), 'invalid-argument')
    await expectCode(addPayment(deps, owner, { ...base, method: 'noncash' }), 'failed-precondition')
    await expectCode(addPayment(deps, owner, { ...base, paidAt: T0 + 5 * 86_400_000 }), 'invalid-argument')
    expect((await readFundraiser(fid))?.totals.collected).toBe(0)
  })

  it('без словника відомий донор вказується імʼям', async () => {
    const fid = await create()
    await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash', donor: 'known', participantName: '  Іван   Петренко ' })
    const part = await readView(fid, 'participants')
    expect(part?.contributors).toEqual([{ key: 'f:іван петренко', name: 'Іван Петренко', sum: 10_000 }])
    await expectCode(addPayment(deps, owner, { fid, amount: 100, method: 'cash', donor: 'known' }), 'invalid-argument')
  })

  it('права: чужий збір, неіснуючий, некоректний код', async () => {
    const fid = await create()
    const input = { amount: 100, method: 'cash' as const }
    await expectCode(addPayment(deps, stranger, { fid, ...input }), 'permission-denied')
    await expectCode(addPayment(deps, owner, { fid: '0zzzzzzzzzzzz', ...input }), 'not-found')
    await expectCode(addPayment(deps, owner, { fid: 'whatever', ...input }), 'invalid-argument')
  })

  it('відхилення: підсумки, чек і проєкції повертаються назад; повтор - без наслідків', async () => {
    const fid = await create({ audience: flats })
    const { pid, receiptCode } = await addPayment(deps, owner, { fid, amount: 150_000, method: 'cash', donor: 'known', participantKey: '5' })
    await rejectPayment(deps, owner, { fid, pid })
    await rejectPayment(deps, owner, { fid, pid })

    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.totals.collected).toBe(0)
    expect(f.totals.byKey).toEqual({})
    expect(f.recentPayments).toEqual([])
    expect((await readView(fid, 'public'))?.collected).toBe(0)
    expect(await read(`receipts/${receiptCode}`)).toBeUndefined()
    expect(await read(`receiptLinks/${receiptCode}`)).toBeUndefined()
    expect((await read<PaymentDoc>(`fundraisers/${fid}/payments/${pid}`))?.state).toBe('rejected')
    // Слід лишається в журналі.
    const journal = await readAll<JournalDoc>(`fundraisers/${fid}/journal`)
    expect(journal.filter((j) => j.action === 'payment.reject')).toHaveLength(1)
    await expectCode(updatePayment(deps, owner, { fid, pid, patch: { note: 'x' } }), 'failed-precondition')
  })

  it('зміна донора перераховує внески без зміни загальної суми', async () => {
    const fid = await create({ audience: flats })
    const { pid } = await addPayment(deps, owner, { fid, amount: 20_000, method: 'cash', donor: 'unknown' })
    await updatePayment(deps, owner, { fid, pid, patch: { donor: 'known', participantKey: '7' } })
    let f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.totals.collected).toBe(20_000)
    expect(f.totals.anon).toBe(0)
    expect(f.totals.byKey['7']?.shown).toBe(20_000)

    await updatePayment(deps, owner, { fid, pid, patch: { donor: 'hidden' } })
    f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.totals.byKey['7']).toEqual({ name: 'квартира 7', shown: 0, hidden: 20_000 })
    expect(f.totals.anon).toBe(20_000)
    expect((await readView(fid, 'participants'))?.contributors).toEqual([])
  })
})

describe('ціль, автозакриття, режим «мінус витрати»', () => {
  it('автозакриття при досягненні цілі; після завершення платежі не приймаються', async () => {
    const fid = await create({ target: { amount: 100_000, mode: 'fixed', onReach: 'autoclose' } })
    await addPayment(deps, owner, { fid, amount: 100_000, method: 'cash' })
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.status).toBe('completed')
    expect(f.completedAt).toBe(T0)
    expect((await readView(fid, 'public'))?.status).toBe('completed')
    await expectCode(addPayment(deps, owner, { fid, amount: 100, method: 'cash' }), 'failed-precondition')

    await setFundraiserStatus(deps, owner, { fid, status: 'active' })
    const reopened = (await readFundraiser(fid)) as FundraiserDoc
    expect(reopened.status).toBe('active')
    expect(reopened.completedAt).toBeNull()
  })

  it('onReach=continue: збір не закривається', async () => {
    const fid = await create({ target: { amount: 100_000, mode: 'fixed', onReach: 'continue' } })
    await addPayment(deps, owner, { fid, amount: 150_000, method: 'cash' })
    expect((await readFundraiser(fid))?.status).toBe('active')
  })

  it('мінус витрати: збирали 1000, витратили 200 → 800; звичайний режим лишає 1000', async () => {
    const minus = await create({ target: { amount: 1_000_000, mode: 'minus_expenses', onReach: 'continue' } })
    const fixed = await create({ target: { amount: 1_000_000, mode: 'fixed', onReach: 'continue' } })
    for (const fid of [minus, fixed]) {
      await addPayment(deps, owner, { fid, amount: 100_000, method: 'cash' })
      await addExpense(deps, owner, { fid, title: 'Матеріали', amount: 20_000 })
    }
    expect((await readView(minus, 'public'))?.collected).toBe(80_000)
    expect((await readView(fixed, 'public'))?.collected).toBe(100_000)
    // Витрати за замовчуванням видно лише учасникам: публічно вони не розкриваються.
    expect((await readView(minus, 'public'))?.spent).toBeNull()
    expect((await readView(minus, 'participants'))?.spent).toBe(20_000)
  })

  it('відхилення витрати піднімає прогрес і може автоматично закрити збір', async () => {
    const fid = await create({ target: { amount: 100_000, mode: 'minus_expenses', onReach: 'autoclose' } })
    const { eid } = await addExpense(deps, owner, { fid, title: 'Цегла', amount: 30_000, links: ['https://shop.example/1', 'https://shop.example/2'] })
    await addPayment(deps, owner, { fid, amount: 110_000, method: 'cash' })
    // Прогрес = 110000 - 30000 = 80000 < цілі: збір активний.
    expect(((await readFundraiser(fid)) as FundraiserDoc).status).toBe('active')
    expect((await readView(fid, 'public'))?.collected).toBe(80_000)

    await rejectExpense(deps, owner, { fid, eid })
    // Після відхилення витрати прогрес = 110000 ≥ цілі: автозакриття.
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.totals.spent).toBe(0)
    expect(f.status).toBe('completed')
    expect((await read<ExpenseDoc>(`fundraisers/${fid}/expenses/${eid}`))?.state).toBe('rejected')
    expect((await readView(fid, 'participants'))?.expenses).toEqual([])
  })

  it('повторний внесок від учасника, який уже вносив, потребує підтвердження', async () => {
    const fid = await create({ audience: flats })
    const first = { fid, amount: 10_000, method: 'cash', donor: 'known', participantKey: '3' }
    await addPayment(deps, owner, first)

    const error = (await addPayment(deps, owner, first).then(
      () => null,
      (e: unknown) => e,
    )) as { code?: string; details?: { reason?: string } } | null
    expect(error?.code).toBe('failed-precondition')
    expect(error?.details?.reason).toBe('repeat-payment')
    expect(((await readFundraiser(fid)) as FundraiserDoc).totals.collected).toBe(10_000)

    // З підтвердженням проходить, і в журналі лишається слід.
    await addPayment(deps, owner, { ...first, confirmRepeat: true })
    expect(((await readFundraiser(fid)) as FundraiserDoc).totals.collected).toBe(20_000)
    const journal = await readAll<JournalDoc>(`fundraisers/${fid}/journal`)
    expect(journal.filter((j) => j.details?.repeat === true)).toHaveLength(1)

    // Інший учасник і платіж без відомого донора не перепитуються.
    await addPayment(deps, owner, { ...first, participantKey: '4' })
    await addPayment(deps, owner, { fid, amount: 5_000, method: 'cash', donor: 'unknown' })
  })

  it('привʼязка платежу до учасника, який уже вносив, теж перепитує', async () => {
    const fid = await create({ audience: flats })
    await addPayment(deps, owner, { fid, amount: 10_000, method: 'cash', donor: 'known', participantKey: '5' })
    const { pid } = await addPayment(deps, owner, { fid, amount: 7_000, method: 'cash', donor: 'unknown' })

    await expectCode(updatePayment(deps, owner, { fid, pid, patch: { donor: 'known', participantKey: '5' } }), 'failed-precondition')
    expect((await read<PaymentDoc>(`fundraisers/${fid}/payments/${pid}`))?.participant).toBeNull()

    await updatePayment(deps, owner, { fid, pid, patch: { donor: 'known', participantKey: '5' }, confirmRepeat: true })
    expect((await read<PaymentDoc>(`fundraisers/${fid}/payments/${pid}`))?.participant?.key).toBe('5')

    // Привʼязка до іншого учасника питань не викликає; зміна нотатки вже привʼязаного платежу - теж.
    const other = await addPayment(deps, owner, { fid, amount: 3_000, method: 'cash', donor: 'unknown' })
    await updatePayment(deps, owner, { fid, pid: other.pid, patch: { donor: 'known', participantKey: '6' } })
    await updatePayment(deps, owner, { fid, pid, patch: { note: 'за листопад' } })
  })

  it('покрити витрати: «кава» йде в мінус, видно баланс та орієнтир, збір сам не закривається', async () => {
    const fid = await create({
      target: { amount: null, mode: 'cover_expenses', onReach: 'autoclose' },
      audience: { kind: 'list', label: 'колега', items: [{ name: 'Оля' }, { name: 'Іван' }, { name: 'Марта' }, { name: 'Петро' }] },
    })
    await addExpense(deps, owner, { fid, title: 'Кава', amount: 40_000 })
    let view = await readView(fid, 'public')
    expect(view?.collected).toBe(-40_000)
    // Потребу й орієнтир частки рахує клієнт; сервер віддає баланс і розмір словника.
    expect(view?.audienceSize).toBe(4)

    // Зібрали рівно стільки, скільки витратили: баланс нуль, орієнтира немає, а збір лишається активним.
    await addPayment(deps, owner, { fid, amount: 40_000, method: 'cash' })
    view = await readView(fid, 'public')
    expect(view?.collected).toBe(0)
    expect(((await readFundraiser(fid)) as FundraiserDoc).status).toBe('active')
  })

  describe('плани', () => {
    const DAY_MS = 86_400_000
    const plan = (overrides: Record<string, unknown> = {}) => ({
      description: 'Заміна шин',
      amount: { min: 800_000, max: 1_200_000 },
      window: { from: T0, to: T0 + 10 * DAY_MS },
      ...overrides,
    })

    it('зберігаються цілим масивом, новим планам сервер призначає id, зміна лишає слід у журналі', async () => {
      const fid = await create()
      await updateFundraiser(deps, owner, { fid, patch: { plans: [plan(), plan({ description: 'Страхування' })] } })
      const f = (await readFundraiser(fid)) as FundraiserDoc
      expect(f.plans).toHaveLength(2)
      expect(f.plans?.[0]).toMatchObject({ description: 'Заміна шин', closed: 0, repeat: null })
      expect(new Set(f.plans?.map((p) => p.id)).size).toBe(2)
      const journal = await readAll<JournalDoc>(`fundraisers/${fid}/journal`)
      expect(journal.some((j) => Array.isArray(j.details.fields) && (j.details.fields as string[]).includes('plans'))).toBe(true)
    })

    it('повторне збереження без змін нічого не пише', async () => {
      const fid = await create()
      await updateFundraiser(deps, owner, { fid, patch: { plans: [plan()] } })
      const saved = ((await readFundraiser(fid)) as FundraiserDoc).plans ?? []
      const before = ((await readFundraiser(fid)) as FundraiserDoc).updatedAt
      deps.clock.t = T0 + 5_000
      await updateFundraiser(deps, owner, { fid, patch: { plans: saved } })
      expect(((await readFundraiser(fid)) as FundraiserDoc).updatedAt).toBe(before)
    })

    it('плани бачать за рівнем видимості: за замовчуванням лише учасники', async () => {
      const fid = await create({ plans: [plan()] })
      expect((await readView(fid, 'public'))?.plans).toBeNull()
      expect((await readView(fid, 'participants'))?.plans).toHaveLength(1)

      await updateFundraiser(deps, owner, { fid, patch: { visibility: { plans: 'public' } } })
      expect((await readView(fid, 'public'))?.plans).toHaveLength(1)
      await updateFundraiser(deps, owner, { fid, patch: { visibility: { plans: 'hidden' } } })
      expect((await readView(fid, 'participants'))?.plans).toBeNull()
    })

    it('закрите повторення зберігається, чужий збір змінити не можна', async () => {
      const fid = await create({ plans: [plan({ repeat: { period: { kind: 'month' }, until: null } })] })
      const saved = ((await readFundraiser(fid)) as FundraiserDoc).plans ?? []
      await updateFundraiser(deps, owner, { fid, patch: { plans: saved.map((p) => ({ ...p, closed: 1 })) } })
      expect(((await readFundraiser(fid)) as FundraiserDoc).plans?.[0]?.closed).toBe(1)
      await expectCode(updateFundraiser(deps, stranger, { fid, patch: { plans: [] } }), 'permission-denied')
    })

    it('некоректні плани відхиляються', async () => {
      const fid = await create()
      const bad = (p: Record<string, unknown>) => updateFundraiser(deps, owner, { fid, patch: { plans: [plan(p)] } })
      await expectCode(bad({ amount: { min: 2_000, max: 1_000 } }), 'invalid-argument')
      await expectCode(bad({ window: { from: T0 + DAY_MS, to: T0 } }), 'invalid-argument')
      await expectCode(bad({ description: '  ' }), 'invalid-argument')
      await expectCode(updateFundraiser(deps, owner, { fid, patch: { plans: Array.from({ length: 51 }, () => plan()) } }), 'invalid-argument')
    })

    it('режим «покрити витрати + запас»: цільова сума не задається, збір не закривається, плани у проєкції', async () => {
      await expectCode(
        createFundraiser(deps, owner, fundraiserInput({ target: { amount: 100_000, mode: 'cover_reserve', onReach: 'continue' } })),
        'invalid-argument',
      )
      const fid = await create({ target: { amount: null, mode: 'cover_reserve', onReach: 'autoclose' }, plans: [plan()] })
      await addPayment(deps, owner, { fid, amount: 5_000_000, method: 'cash' })
      expect(((await readFundraiser(fid)) as FundraiserDoc).status).toBe('active')
      const view = await readView(fid, 'participants')
      expect(view?.collected).toBe(5_000_000)
      expect(view?.plans?.[0]?.amount).toEqual({ min: 800_000, max: 1_200_000 })
    })
  })

  it('покрити витрати: цільова сума в цьому режимі відхиляється', async () => {
    await expectCode(
      createFundraiser(deps, owner, fundraiserInput({ target: { amount: 100_000, mode: 'cover_expenses', onReach: 'continue' } })),
      'invalid-argument',
    )
  })

  it('перемикання статусу завершено/відновлено фіксує completedAt', async () => {
    const fid = await create()
    deps.clock.t = T0 + 5000
    await setFundraiserStatus(deps, owner, { fid, status: 'completed' })
    expect(((await readFundraiser(fid)) as FundraiserDoc).completedAt).toBe(T0 + 5000)
    await expectCode(setFundraiserStatus(deps, owner, { fid, status: 'blocked' as 'active' }), 'invalid-argument')
  })
})

describe('періодичні збори', () => {
  const DAY_MS = 86_400_000
  // Початок розкладу - 1-ше число місяця, у якому «зараз» (T0): жовтень 2026, період №0.
  const anchor = fromKyiv({ ...kyivParts(T0), d: 1, h: 0, mi: 0, s: 0 })
  const schedule = { period: { kind: 'month' }, anchor, until: null, amounts: [{ from: 0, amount: 100_000 }] }
  const team = { kind: 'list', label: 'колега', items: [{ name: 'Оля' }, { name: 'Іван' }, { name: 'Марта' }] }
  const createRecurring = (extra: Record<string, unknown> = {}) => create({ audience: team, recurring: schedule, ...extra })
  const keyOf = async (fid: string, name: string) => {
    const f = (await readFundraiser(fid)) as FundraiserDoc
    return f.audience?.kind === 'list' ? (f.audience.items.find((item) => item.name === name)?.key as string) : ''
  }
  const pay = (fid: string, participantKey: string, extra: Record<string, unknown> = {}) =>
    addPayment(deps, owner, { fid, amount: 100_000, method: 'cash', donor: 'known', participantKey, ...extra })

  it('потребує словника учасників, а виняткових умов у клієнта не приймає', async () => {
    await expectCode(createFundraiser(deps, owner, fundraiserInput({ recurring: schedule })), 'invalid-argument')
    const fid = await createRecurring()
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.recurring).toMatchObject({ period: { kind: 'month' }, anchor, until: null, members: {} })
    // Власний `members` від клієнта ігнорується (zod відкидає зайві поля).
    const sneaky = await create({ audience: team, recurring: { ...schedule, members: { x: { since: 99 } } } })
    expect(((await readFundraiser(sneaky)) as FundraiserDoc).recurring?.members).toEqual({})
  })

  it('таблиця внесків потрапляє в проєкцію для учасників: сума з внесків, без прив’язки прихованих', async () => {
    const fid = await createRecurring()
    const olya = await keyOf(fid, 'Оля')
    await pay(fid, olya)
    const view = await readView(fid, 'participants')
    expect(view?.periodic).toMatchObject({ voluntary: false, size: 3 })
    expect(view?.periodic?.rows.find((row) => row.key === olya)?.credit).toBe(100_000)
    expect((await readView(fid, 'public'))?.periodic).toBeNull()
  })

  it('приховані внески заборонені, але до появи періодичності й у звичайних зборах працюють', async () => {
    const fid = await createRecurring()
    const olya = await keyOf(fid, 'Оля')
    await expectCode(pay(fid, olya, { donor: 'hidden' }), 'failed-precondition')
    const plain = await create({ audience: team })
    await addPayment(deps, owner, { fid: plain, amount: 50_000, method: 'cash', donor: 'hidden', participantKey: await keyOf(plain, 'Оля') })
  })

  it('повторний внесок перепитується за період, а не за весь збір', async () => {
    const fid = await createRecurring()
    const olya = await keyOf(fid, 'Оля')
    await pay(fid, olya)

    const error = (await pay(fid, olya).then(
      () => null,
      (e: unknown) => e,
    )) as { code?: string; details?: { reason?: string; scope?: string } } | null
    expect(error?.code).toBe('failed-precondition')
    expect(error?.details).toMatchObject({ reason: 'repeat-payment', scope: 'period' })

    // З підтвердженням той самий період проходить; попередній (до початку розкладу) - не повтор.
    await pay(fid, olya, { confirmRepeat: true })
    await pay(fid, olya, { paidAt: anchor - 3 * DAY_MS })
    // Наступний період теж не повтор.
    deps.clock.t = anchor + 40 * DAY_MS
    await pay(fid, olya)
    expect(((await readFundraiser(fid)) as FundraiserDoc).totals.collected).toBe(400_000)
  })

  it('відхилений платіж не вважається внеском за період', async () => {
    const fid = await createRecurring()
    const olya = await keyOf(fid, 'Оля')
    const { pid } = await pay(fid, olya)
    await rejectPayment(deps, owner, { fid, pid })
    await pay(fid, olya)
  })

  it('анонімний внесок змінює суму, але не закриває чужих боргів і не потрапляє в таблицю', async () => {
    const fid = await createRecurring()
    const olya = await keyOf(fid, 'Оля')
    // Навіть якщо клієнт надішле ключ учасника, «невідомий» донор лишається без привʼязки.
    await addPayment(deps, owner, { fid, amount: 100_000, method: 'cash', donor: 'unknown', participantKey: olya })
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.totals.collected).toBe(100_000)
    expect(f.totals.anon).toBe(100_000)
    expect(f.totals.byKey[olya]).toBeUndefined()
    const view = await readView(fid, 'participants')
    expect(view?.anonSum).toBe(100_000)
    expect(view?.recent?.map((r) => r.name)).toEqual([null])
    expect(view?.periodic?.rows.every((row) => row.credit === 0)).toBe(true)
  })

  it('діапазон: участь починається з періоду першого внеску', async () => {
    const fid = await create({ audience: { kind: 'range', label: 'квартира', min: 1, max: 10 }, recurring: schedule })
    deps.clock.t = anchor + 100 * DAY_MS
    await addPayment(deps, owner, { fid, amount: 100_000, method: 'cash', donor: 'known', participantKey: '3', paidAt: anchor + 70 * DAY_MS })
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.recurring?.members['3']).toEqual({ since: 2 })
    // Другий внесок вже не змінює початок участі.
    await addPayment(deps, owner, { fid, amount: 100_000, method: 'cash', donor: 'known', participantKey: '3', paidAt: anchor + 100 * DAY_MS })
    expect(((await readFundraiser(fid)) as FundraiserDoc).recurring?.members['3']).toEqual({ since: 2 })
    // У проєкції діапазону лише ті, хто вносив.
    const view = await readView(fid, 'participants')
    expect(view?.periodic).toMatchObject({ voluntary: true, size: 10 })
    expect(view?.periodic?.rows.map((row) => row.key)).toEqual(['3'])
  })

  it('новий учасник списку платить з поточного періоду, видалений втрачає умови', async () => {
    const fid = await createRecurring()
    const f = (await readFundraiser(fid)) as FundraiserDoc
    const items = f.audience?.kind === 'list' ? f.audience.items : []
    deps.clock.t = anchor + 70 * DAY_MS // період №2
    await updateFundraiser(deps, owner, { fid, patch: { audience: { kind: 'list', label: 'колега', items: [...items, { name: 'Новачок' }] } } })
    const after = (await readFundraiser(fid)) as FundraiserDoc
    const fresh = after.audience?.kind === 'list' ? after.audience.items.find((item) => item.name === 'Новачок') : undefined
    expect(after.recurring?.members[fresh?.key as string]).toEqual({ since: 2 })

    await updateFundraiser(deps, owner, { fid, patch: { audience: { kind: 'list', label: 'колега', items: items.slice(0, 2) } } })
    expect(Object.keys(((await readFundraiser(fid)) as FundraiserDoc).recurring?.members ?? {})).toEqual([])
  })

  it('умови учасника: власна сума й вихід; діапазон і чужий збір не підходять', async () => {
    const fid = await createRecurring()
    const olya = await keyOf(fid, 'Оля')
    await setParticipantTerms(deps, owner, { fid, key: olya, amount: 50_000, until: anchor + 75 * DAY_MS })
    expect(((await readFundraiser(fid)) as FundraiserDoc).recurring?.members[olya]).toEqual({ amount: 50_000, until: 2 })
    await setParticipantTerms(deps, owner, { fid, key: olya, amount: null, until: null })
    expect(((await readFundraiser(fid)) as FundraiserDoc).recurring?.members[olya]).toBeUndefined()

    await expectCode(setParticipantTerms(deps, stranger, { fid, key: olya, amount: 1_000, until: null }), 'permission-denied')
    await expectCode(setParticipantTerms(deps, owner, { fid, key: 'nope', amount: 1_000, until: null }), 'not-found')
    const range = await create({ audience: { kind: 'range', label: 'квартира', min: 1, max: 5 }, recurring: schedule })
    await expectCode(setParticipantTerms(deps, owner, { fid: range, key: '2', amount: 1_000, until: null }), 'failed-precondition')
    const plain = await create({ audience: team })
    await expectCode(setParticipantTerms(deps, owner, { fid: plain, key: 'i0', amount: 1_000, until: null }), 'failed-precondition')
  })

  it('минуле не переписується: початок розкладу після внесків і сума за поточний період заморожені', async () => {
    const fid = await createRecurring()
    const olya = await keyOf(fid, 'Оля')
    // Розклад ще без внесків можна змінити.
    await updateFundraiser(deps, owner, { fid, patch: { recurring: { ...schedule, anchor: anchor - 30 * DAY_MS } } })
    await updateFundraiser(deps, owner, { fid, patch: { recurring: schedule } })
    await pay(fid, olya)

    await expectCode(updateFundraiser(deps, owner, { fid, patch: { recurring: { ...schedule, anchor: anchor - 30 * DAY_MS } } }), 'failed-precondition')
    await expectCode(updateFundraiser(deps, owner, { fid, patch: { recurring: { ...schedule, amounts: [{ from: 0, amount: 120_000 }] } } }), 'failed-precondition')
    // Нова сума з наступного періоду - можна, і історія зберігається.
    const amounts = [{ from: 0, amount: 100_000 }, { from: 1, amount: 120_000 }]
    await updateFundraiser(deps, owner, { fid, patch: { recurring: { ...schedule, amounts } } })
    expect(((await readFundraiser(fid)) as FundraiserDoc).recurring?.amounts).toEqual(amounts)
  })

  it('вимкнути періодичність можна, а залишити без словника - ні', async () => {
    const fid = await createRecurring()
    await updateFundraiser(deps, owner, { fid, patch: { recurring: null } })
    expect(((await readFundraiser(fid)) as FundraiserDoc).recurring).toBeNull()
    expect((await readView(fid, 'participants'))?.periodic).toBeNull()

    const withRec = await createRecurring()
    await expectCode(updateFundraiser(deps, owner, { fid: withRec, patch: { audience: null } }), 'failed-precondition')
  })
})

describe('налаштування', () => {
  it('видимість: похідне не може бути видимішим за джерело', async () => {
    const fid = await create()
    await updateFundraiser(deps, owner, { fid, patch: { visibility: { collected: 'participants', timeline: 'public', contributors: 'public' } } })
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.visibility.collected).toBe('participants')
    expect(f.visibility.timeline).toBe('participants')
    expect(f.visibility.contributors).toBe('participants')
    expect((await readView(fid, 'public'))?.collected).toBeNull()
    expect((await readView(fid, 'participants'))?.collected).toBe(0)
  })

  it('змінена проєкція переписується, а незмінена - ні', async () => {
    const fid = await create()
    await addPayment(deps, owner, { fid, amount: 5_000, method: 'cash' })
    const before = (await db.doc(`fundraisers/${fid}/views/participants`).get()).updateTime
    // Зміна тільки тієї частини, яку учасники не бачать: прихований за замовчуванням paymentSource.
    await updateFundraiser(deps, owner, { fid, patch: { visibility: { paymentSource: 'hidden' } } })
    const after = (await db.doc(`fundraisers/${fid}/views/participants`).get()).updateTime
    expect(after?.toMillis()).toBe(before?.toMillis())
  })

  it('словник: ключі списку стабільні між редагуваннями', async () => {
    const fid = await create({ audience: { kind: 'list', label: 'відділ', items: [{ name: 'Бухгалтерія' }, { name: 'ІТ' }] } })
    const first = (await readFundraiser(fid)) as FundraiserDoc
    const items = first.audience?.kind === 'list' ? first.audience.items : []
    expect(items.map((i) => i.key)).toEqual(['i1', 'i2'])
    await updateFundraiser(deps, owner, {
      fid,
      patch: { audience: { kind: 'list', label: 'відділ', items: [{ key: 'i2', name: 'ІТ-відділ' }, { name: 'Склад' }] } },
    })
    const next = (await readFundraiser(fid)) as FundraiserDoc
    expect(next.audience?.kind === 'list' && next.audience.items).toEqual([
      { key: 'i2', name: 'ІТ-відділ' },
      { key: 'i3', name: 'Склад' },
    ])
  })

  it('перевіряє дедлайн і права', async () => {
    const fid = await create()
    await expectCode(updateFundraiser(deps, owner, { fid, patch: { deadlineAt: T0 - 90 * 86_400_000 } }), 'invalid-argument')
    await expectCode(updateFundraiser(deps, stranger, { fid, patch: { title: 'Хак' } }), 'permission-denied')
  })

  it('перерахунок виправляє зіпсовані підсумки', async () => {
    const fid = await create({ audience: flats })
    await addPayment(deps, owner, { fid, amount: 30_000, method: 'cash', donor: 'known', participantKey: '1' })
    await addPayment(deps, owner, { fid, amount: 20_000, method: 'cash' })
    await addExpense(deps, owner, { fid, title: 'Витрата', amount: 5_000 })
    await db.doc(`fundraisers/${fid}`).update({ 'totals.collected': 1, 'totals.spent': 999, 'totals.anon': 7 })
    await recomputeFundraiser(deps, owner, { fid })
    const f = (await readFundraiser(fid)) as FundraiserDoc
    expect(f.totals).toMatchObject({ collected: 50_000, spent: 5_000, anon: 20_000, paymentsCount: 2, expensesCount: 1 })
    expect((await readView(fid, 'public'))?.collected).toBe(50_000)
  })
})
