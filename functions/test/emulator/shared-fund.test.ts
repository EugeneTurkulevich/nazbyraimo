import { beforeEach, describe, expect, it } from 'vitest'
import { balanceOf, type DebtDoc, type FundraiserDoc, type FundraiserView, type PurchaseDoc, type SettlementDoc, type SocietyDoc } from '@zbyraika/shared'
import type { Actor } from '../../src/core'
import { createCollection, setCollectionMembers } from '../../src/collections'
import { addExpense } from '../../src/expenses'
import { createFundraiser, recomputeFundraiser, setFundraiserStatus, updateFundraiser } from '../../src/fundraisers'
import { addPayment } from '../../src/payments'
import { addPurchase, cancelPurchase, setAutoAcceptance, settleConfirm, settleConfirmQr, settlePaid, settleQr, settleReceived, updatePurchase } from '../../src/society-balance'
import { addSocietyNames, attachFundraiser, createSociety, createSocietyQr, detachFundraiser, joinSociety } from '../../src/societies'
import { clearDb, fundraiserInput, makeDeps, owner, read, readAll, readFundraiser, readView, type TestDeps } from './helpers'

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

interface Group {
  sid: string
  A: string
  B: string
  C: string
  /** Спільний збір «На бензин» (покриття витрат на товаристві). */
  fid: string
}

const COVER = { amount: null, mode: 'cover_expenses', onReach: 'continue' }

/** «Спільне використання авто»: власник (A), Оля (B), Іван (C) і збір на бензин на покриття витрат. */
async function group(): Promise<Group> {
  const { sid, key: A } = await createSociety(deps, owner, { title: 'Спільне авто', nick: 'A' })
  const join = async (actor: Actor, nick: string) => (await joinSociety(deps, actor, { token: (await createSocietyQr(deps, owner, { sid })).token, nick })).key
  const B = await join(olya, 'B')
  const C = await join(ivan, 'C')
  const { fid } = await createFundraiser(deps, owner, fundraiserInput({ title: 'На бензин', societyId: sid, target: COVER }))
  return { sid, A, B, C, fid }
}

const fund = async (fid: string) => (await readFundraiser(fid)) as FundraiserDoc
const purchases = (sid: string) => readAll<PurchaseDoc>(`societies/${sid}/purchases`)
const settlements = (sid: string) => readAll<SettlementDoc>(`societies/${sid}/settlements`)
const society = async (sid: string) => (await read<SocietyDoc>(`societies/${sid}`)) as SocietyDoc

async function owed(sid: string) {
  const out: Record<string, number> = {}
  for (const d of await readAll<DebtDoc>(`societies/${sid}/debts`)) out[d.net > 0 ? `${d.lo}>${d.hi}` : `${d.hi}>${d.lo}`] = Math.abs(d.net)
  return out
}

/** Позиції збору за ніками. */
async function positions(fid: string) {
  const f = await fund(fid)
  return Object.fromEntries(Object.values(f.shared?.positions ?? {}).map((entry) => [entry.name, balanceOf(entry)]))
}

const expense = (g: Group, actor: Actor, total: number, patch: Record<string, unknown> = {}) =>
  addPurchase(deps, actor, { sid: g.sid, fid: g.fid, title: 'Заправка', total, split: { mode: 'equal', keys: [g.A, g.B, g.C] }, ...patch })

describe('створення спільного збору', () => {
  it('збір покриття витрат на товаристві стає спільним; решта зборів - звичайні', async () => {
    const g = await group()
    const f = await fund(g.fid)
    expect(f.societyId).toBe(g.sid)
    expect(f.shared).toEqual({ positions: {}, expenses: 0, transfers: 0 })
    const fixed = await createFundraiser(deps, owner, fundraiserInput({ societyId: g.sid }))
    expect((await fund(fixed.fid)).shared ?? null).toBeNull()
    const free = await createFundraiser(deps, owner, fundraiserInput({ target: COVER }))
    expect((await fund(free.fid)).shared ?? null).toBeNull()
    const reserve = await createFundraiser(deps, owner, fundraiserInput({ societyId: g.sid, target: { amount: null, mode: 'cover_reserve', onReach: 'continue' } }))
    expect((await fund(reserve.fid)).shared ?? null).toBeNull()
  })
})

describe('витрати з платником (приклад: A заправив на 900, B на 1800)', () => {
  it('позиції, підсумки збору, список витрат і борги в балансі товариства', async () => {
    const g = await group()
    await expense(g, owner, 90_000)
    await expense(g, olya, 180_000)
    expect(await positions(g.fid)).toEqual({ A: 0, B: 90_000, C: -90_000 })
    const f = await fund(g.fid)
    expect(f.totals).toMatchObject({ spent: 270_000, collected: 180_000, expensesCount: 2, paymentsCount: 0 })
    expect(f.totals.collected - f.totals.spent).toBe(-90_000)
    expect(f.recentExpenses.map((e) => [e.title, e.amount, e.by, e.payerKey])).toEqual(expect.arrayContaining([['Заправка', 90_000, 'A', g.A], ['Заправка', 180_000, 'B', g.B]]))
    // Ті самі борги, що й у «Покупках» товариства: усе об'єднано в одному балансі.
    expect(await owed(g.sid)).toEqual({ [`${g.A}>${g.B}`]: 30_000, [`${g.C}>${g.A}`]: 30_000, [`${g.C}>${g.B}`]: 60_000 })
    expect((await purchases(g.sid)).every((p) => p.fid === g.fid)).toBe(true)
  })

  it('можна внести за когось: платник - інша людина, а той, хто вніс, бачить запис і може його скасувати', async () => {
    const g = await group()
    const { pid } = await expense(g, owner, 180_000, { payerKey: g.B })
    const purchase = (await purchases(g.sid)).find((p) => p.id === pid) as PurchaseDoc
    expect(purchase).toMatchObject({ payerKey: g.B, createdByUid: 'owner', fid: g.fid })
    expect(purchase.viewerUids.sort()).toEqual(['ivan', 'olya', 'owner'])
    expect(await positions(g.fid)).toEqual({ A: -60_000, B: 120_000, C: -60_000 })
    // Ніхто сторонній не скасує, а платник і той, хто вніс, - можуть.
    await expectCode(cancelPurchase(deps, ivan, { sid: g.sid, pid }), 'permission-denied')
    await cancelPurchase(deps, owner, { sid: g.sid, pid })
    expect(await positions(g.fid)).toEqual({ A: 0, B: 0, C: 0 })
    const again = await expense(g, owner, 60_000, { payerKey: g.B })
    await cancelPurchase(deps, olya, { sid: g.sid, pid: again.pid })
    expect((await fund(g.fid)).totals).toMatchObject({ spent: 0, expensesCount: 0 })
  })

  it('платник без акаунта (лише імʼя) теж можливий', async () => {
    const g = await group()
    await addSocietyNames(deps, owner, { sid: g.sid, names: ['Нестор'] })
    const N = (await society(g.sid)).slots.find((slot) => slot.nick === 'Нестор')?.key as string
    await expense(g, owner, 30_000, { payerKey: N, split: { mode: 'equal', keys: [g.A, N] } })
    expect(await positions(g.fid)).toEqual({ Нестор: 15_000, A: -15_000 })
  })

  it('скасування й зміна повертають і перераховують стан збору та борги', async () => {
    const g = await group()
    const { pid } = await expense(g, owner, 90_000)
    await expense(g, olya, 180_000)
    await updatePurchase(deps, owner, { sid: g.sid, pid, title: 'Заправка (виправлено)', total: 60_000, split: { mode: 'equal', keys: [g.A, g.B, g.C] } })
    expect(await positions(g.fid)).toEqual({ A: -20_000, B: 100_000, C: -80_000 })
    const f = await fund(g.fid)
    expect(f.totals.spent).toBe(240_000)
    expect(f.recentExpenses.find((e) => e.id === pid)?.title).toBe('Заправка (виправлено)')
    await cancelPurchase(deps, owner, { sid: g.sid, pid })
    expect(await positions(g.fid)).toEqual({ A: -60_000, B: 120_000, C: -60_000 })
    expect((await fund(g.fid)).totals).toMatchObject({ spent: 180_000, expensesCount: 1 })
    expect((await fund(g.fid)).recentExpenses.some((e) => e.id === pid)).toBe(false)
    // Платника й збір змінити не можна.
    await expectCode(updatePurchase(deps, olya, { sid: g.sid, pid: (await purchases(g.sid)).find((p) => p.state === 'active')?.id, title: 'x', total: 180_000, split: { mode: 'equal', keys: [g.A, g.B] }, payerKey: g.C }), 'invalid-argument')
  })

  it('платника можна вказати лише для витрат спільного збору; фонд має бути спільним збором цього товариства', async () => {
    const g = await group()
    await expectCode(addPurchase(deps, owner, { sid: g.sid, title: 'Мило', total: 1000, split: { mode: 'equal', keys: [g.A, g.B] }, payerKey: g.B }), 'invalid-argument')
    const plain = await createFundraiser(deps, owner, fundraiserInput({ societyId: g.sid }))
    await expectCode(expense(g, owner, 1000, { fid: plain.fid }), 'failed-precondition')
    const other = await createSociety(deps, owner, { title: 'Інше', nick: 'A' })
    const foreign = await createFundraiser(deps, owner, fundraiserInput({ societyId: other.sid, target: COVER }))
    await expectCode(expense(g, owner, 1000, { fid: foreign.fid }), 'failed-precondition')
    await expectCode(expense(g, owner, 1000, { payerKey: 'nobody' }), 'invalid-argument')
  })

  it('учасник товариства додає витрату, сторонній - ні; завершений збір закритий для змін', async () => {
    const g = await group()
    await expectCode(addPurchase(deps, { uid: 'outsider', displayName: 'Х' }, { sid: g.sid, fid: g.fid, title: 'x', total: 100, split: { mode: 'equal', keys: [g.A, g.B] } }), 'not-found')
    await expense(g, olya, 30_000)
    await setFundraiserStatus(deps, owner, { fid: g.fid, status: 'completed' })
    await expectCode(expense(g, olya, 30_000), 'failed-precondition')
  })
})

describe('внески з отримувачем: передача грошей', () => {
  it('С передає B 900 (з підтвердженням): збір рахує відправника й отримувача, борг зменшується', async () => {
    const g = await group()
    await expense(g, owner, 90_000)
    await expense(g, olya, 180_000)
    const { applied, id } = await settlePaid(deps, ivan, { sid: g.sid, to: g.B, amount: 60_000, fid: g.fid })
    expect(applied).toBe(false)
    // Поки кредитор не підтвердив, збір не змінюється.
    expect((await fund(g.fid)).shared?.transfers).toBe(0)
    await settleConfirm(deps, olya, { sid: g.sid, id })
    expect(await positions(g.fid)).toEqual({ A: 0, B: 30_000, C: -30_000 })
    const f = await fund(g.fid)
    expect(f.shared?.transfers).toBe(1)
    expect(f.totals.paymentsCount).toBe(1)
    expect(f.totals.collected - f.totals.spent).toBe(-30_000)
    expect((await settlements(g.sid)).find((s) => s.id === id)).toMatchObject({ fid: g.fid, from: g.C, to: g.B, state: 'confirmed' })
    expect(await owed(g.sid)).toEqual({ [`${g.A}>${g.B}`]: 30_000, [`${g.C}>${g.A}`]: 30_000 })
  })

  it('кредитор відмічає «отримав» - враховується одразу; QR підтверджується скануванням', async () => {
    const g = await group()
    await expense(g, olya, 90_000)
    await settleReceived(deps, olya, { sid: g.sid, from: g.C, amount: 10_000, fid: g.fid })
    expect(await positions(g.fid)).toEqual({ B: 50_000, A: -30_000, C: -20_000 })
    const qr = await settleQr(deps, ivan, { sid: g.sid, to: g.B, amount: 20_000, fid: g.fid })
    await settleConfirmQr(deps, olya, { token: qr.token })
    expect(await positions(g.fid)).toEqual({ B: 30_000, A: -30_000, C: 0 })
    expect((await fund(g.fid)).shared?.transfers).toBe(2)
  })

  it('внесок наперед: більше за борг дозволено лише в спільному зборі, і завжди з явним підтвердженням', async () => {
    const g = await group()
    await expense(g, owner, 90_000)
    // C винен A 300 грн: у звичайному поверненні більше цієї суми відхиляється.
    await expectCode(settlePaid(deps, ivan, { sid: g.sid, to: g.A, amount: 40_000 }), 'failed-precondition')
    // A вимкнув підтвердження, але внесок наперед (понад борг) однаково чекає його явного підтвердження.
    await setAutoAcceptance(deps, owner, { sid: g.sid, autoAccept: true })
    const early = await settlePaid(deps, ivan, { sid: g.sid, to: g.A, amount: 50_000, fid: g.fid })
    expect(early.applied).toBe(false)
    expect((await settlements(g.sid)).find((s) => s.id === early.id)?.state).toBe('pending')
    // Те, що в межах боргу, враховується одразу.
    const within = await settlePaid(deps, ivan, { sid: g.sid, to: g.A, amount: 20_000, fid: g.fid })
    expect(within.applied).toBe(true)
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 30_000, [`${g.C}>${g.A}`]: 10_000 })
    // Після підтвердження C передав A на 400 грн більше, ніж винен: тепер A винен C.
    await settleConfirm(deps, owner, { sid: g.sid, id: early.id })
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 30_000, [`${g.A}>${g.C}`]: 40_000 })
    expect(await positions(g.fid)).toEqual({ A: -10_000, B: -30_000, C: 40_000 })
  })

  it('вимкнення підтвердження не проштовхує внесок наперед, що чекає', async () => {
    const g = await group()
    await expense(g, owner, 90_000)
    const early = await settlePaid(deps, ivan, { sid: g.sid, to: g.A, amount: 50_000, fid: g.fid })
    const result = await setAutoAcceptance(deps, owner, { sid: g.sid, autoAccept: true })
    expect(result.applied).toBe(0)
    expect((await settlements(g.sid)).find((s) => s.id === early.id)?.state).toBe('pending')
  })

  it('передача в збір, який не спільний, відхиляється; в завершений - теж', async () => {
    const g = await group()
    await expense(g, owner, 90_000)
    const plain = await createFundraiser(deps, owner, fundraiserInput({ societyId: g.sid }))
    await expectCode(settlePaid(deps, ivan, { sid: g.sid, to: g.A, amount: 1000, fid: plain.fid }), 'failed-precondition')
    await setFundraiserStatus(deps, owner, { fid: g.fid, status: 'completed' })
    await expectCode(settlePaid(deps, ivan, { sid: g.sid, to: g.A, amount: 1000, fid: g.fid }), 'failed-precondition')
  })
})

describe('запобіжники старих потоків', () => {
  it('внески власнику, витрати власника, колекції й зміна режиму в спільному зборі не діють', async () => {
    const g = await group()
    await expectCode(addPayment(deps, owner, { fid: g.fid, amount: 1000, method: 'cash' }), 'failed-precondition')
    await expectCode(addExpense(deps, owner, { fid: g.fid, title: 'Бензин', amount: 1000 }), 'failed-precondition')
    const { cid } = await createCollection(deps, owner, { title: 'Колекція' })
    await expectCode(setCollectionMembers(deps, owner, { cid, add: [g.fid], remove: [] }), 'failed-precondition')
    await expectCode(updateFundraiser(deps, owner, { fid: g.fid, patch: { target: { amount: 100_000, mode: 'fixed', onReach: 'continue' } } }), 'failed-precondition')
    await updateFundraiser(deps, owner, { fid: g.fid, patch: { title: 'Бензин на авто' } })
    expect((await fund(g.fid)).title).toBe('Бензин на авто')
  })

  it('перерахунок підсумків не псує спільний збір', async () => {
    const g = await group()
    await expense(g, owner, 90_000)
    await recomputeFundraiser(deps, owner, { fid: g.fid })
    expect((await fund(g.fid)).totals).toMatchObject({ spent: 90_000, expensesCount: 1 })
  })

  it('призначення наявного збору: порожній покриття стає спільним, із записами - відхиляється; відвʼязати можна лише без руху', async () => {
    const g = await group()
    const empty = await createFundraiser(deps, owner, fundraiserInput({ target: COVER }))
    await attachFundraiser(deps, owner, { sid: g.sid, fid: empty.fid })
    expect((await fund(empty.fid)).shared).toEqual({ positions: {}, expenses: 0, transfers: 0 })
    await detachFundraiser(deps, owner, { fid: empty.fid })
    expect((await fund(empty.fid)).shared ?? null).toBeNull()

    const used = await createFundraiser(deps, owner, fundraiserInput({ target: COVER }))
    await addExpense(deps, owner, { fid: used.fid, title: 'Бензин', amount: 5000 })
    await expectCode(attachFundraiser(deps, owner, { sid: g.sid, fid: used.fid }), 'failed-precondition')

    await expense(g, owner, 90_000)
    await expectCode(detachFundraiser(deps, owner, { fid: g.fid }), 'failed-precondition')
  })
})

describe('проєкції', () => {
  it('учасникам видно позиції всіх, публічна проєкція порожня', async () => {
    const g = await group()
    await expense(g, owner, 90_000)
    await expense(g, olya, 180_000)
    const participants = (await readView(g.fid, 'participants')) as FundraiserView
    expect(participants.title).toBe('На бензин')
    expect(participants.spent).toBe(270_000)
    expect(participants.shared).toMatchObject({ sid: g.sid, need: 90_000, expenses: 2, transfers: 0 })
    expect(participants.shared?.rows.map((row) => [row.name, row.spent, row.share, row.balance])).toEqual([
      ['B', 180_000, 90_000, 90_000],
      ['A', 90_000, 90_000, 0],
      ['C', 0, 90_000, -90_000],
    ])
    expect(participants.expenses?.map((e) => e.by).sort()).toEqual(['A', 'B'])
    const pub = (await readView(g.fid, 'public')) as FundraiserView
    expect(pub).toMatchObject({ title: '', collected: null, spent: null, expenses: null, membersOnly: true })
    expect(pub.shared).toBeUndefined()
  })

  it('учасники товариства мають доступ до збору автоматично', async () => {
    const g = await group()
    expect((await readAll<{ uid: string }>(`fundraisers/${g.fid}/members`)).map((m) => m.uid).sort()).toEqual(['ivan', 'olya'])
  })
})

