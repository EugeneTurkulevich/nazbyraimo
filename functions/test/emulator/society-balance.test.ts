import { beforeEach, describe, expect, it } from 'vitest'
import { SOCIETY_QR_MINUTES, balances, debtsFromEdges, fromKyiv, kyivParts, type DebtDoc, type FundraiserDoc, type InboxDoc, type LedgerDoc, type PaymentDoc, type PurchaseDoc, type SettlementDoc, type SocietyDoc } from '@zbyraika/shared'
import type { Actor } from '../../src/core'
import {
  addPurchase,
  cancelPurchase,
  netSociety,
  setAutoAcceptance,
  settleCancel,
  settleConfirm,
  settleConfirmQr,
  settlePaid,
  settlePreview,
  settleQr,
  settleReceived,
  settleReject,
  updatePurchase,
} from '../../src/society-balance'
import { addSocietyNames, createSociety, createSocietyQr, joinSociety, leaveSociety, purgeExpiredInvites } from '../../src/societies'
import { createFundraiser } from '../../src/fundraisers'
import { addPayment } from '../../src/payments'
import { T0, clearDb, fundraiserInput, makeDeps, owner, read, readAll, readFundraiser, type TestDeps } from './helpers'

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
const zina: Actor = { uid: 'zina', displayName: 'Зіна' }
const outsider: Actor = { uid: 'outsider', displayName: 'Стороння' }

const society = async (sid: string) => (await read<SocietyDoc>(`societies/${sid}`)) as SocietyDoc
const debtDocs = (sid: string) => readAll<DebtDoc>(`societies/${sid}/debts`)
const ledger = (sid: string) => readAll<LedgerDoc>(`societies/${sid}/ledger`)
const purchases = (sid: string) => readAll<PurchaseDoc>(`societies/${sid}/purchases`)
const settlements = (sid: string) => readAll<SettlementDoc>(`societies/${sid}/settlements`)
const inbox = (uid: string) => readAll<InboxDoc>(`users/${uid}/inbox`)

/** Стан боргів як «a>b» → сума. */
async function owed(sid: string) {
  const out: Record<string, number> = {}
  for (const d of await debtDocs(sid)) out[d.net > 0 ? `${d.lo}>${d.hi}` : `${d.hi}>${d.lo}`] = Math.abs(d.net)
  return out
}

interface Group {
  sid: string
  A: string
  B: string
  C: string
  D: string
}

/** Власник (A), Оля (B), Іван (C), Зіна (D) - усі учасники. */
async function group(): Promise<Group> {
  const { sid, key: A } = await createSociety(deps, owner, { title: 'Будинок', nick: 'Власник' })
  const join = async (actor: Actor, nick: string) => {
    const qr = await createSocietyQr(deps, owner, { sid })
    return (await joinSociety(deps, actor, { token: qr.token, nick })).key
  }
  return { sid, A, B: await join(olya, 'Оля'), C: await join(ivan, 'Іван'), D: await join(zina, 'Зіна') }
}

const buy = (g: Group, actor: Actor, total: number, keys: string[], title = 'Покупка') => addPurchase(deps, actor, { sid: g.sid, title, total, split: { mode: 'equal', keys } })

describe('покупка', () => {
  it('порівну між вибраними: частка платника входить, залишок копійок йому; борги, реєстр і видимість', async () => {
    const g = await group()
    const { pid } = await buy(g, owner, 1000, [g.A, g.B, g.C], 'Пральна машина')
    const purchase = (await purchases(g.sid))[0] as PurchaseDoc
    expect(purchase).toMatchObject({ id: pid, title: 'Пральна машина', payerKey: g.A, total: 1000, state: 'active', shares: { [g.A]: 334, [g.B]: 333, [g.C]: 333 } })
    expect(purchase.viewerUids.sort()).toEqual(['ivan', 'olya', 'owner'])
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 333, [`${g.C}>${g.A}`]: 333 })
    // Покупки Зіни це не стосується: вона не серед тих, хто бачить покупку й борги.
    const debts = await debtDocs(g.sid)
    expect(debts.every((d) => !d.viewerUids.includes('zina'))).toBe(true)
    expect((await ledger(g.sid)).every((e) => e.kind === 'purchase' && !e.viewerUids.includes('zina'))).toBe(true)
  })

  it('різні суми, платник не ділить на себе', async () => {
    const g = await group()
    await addPurchase(deps, olya, { sid: g.sid, title: 'Подарунок', total: 900, split: { mode: 'amounts', shares: [{ key: g.A, amount: 500 }, { key: g.C, amount: 400 }] } })
    expect(await owed(g.sid)).toEqual({ [`${g.A}>${g.B}`]: 500, [`${g.C}>${g.B}`]: 400 })
  })

  it('перевірки: сума, учасники, «лише я», чужі, вийшлі', async () => {
    const g = await group()
    await expectCode(addPurchase(deps, outsider, { sid: g.sid, title: 'х', total: 100, split: { mode: 'equal', keys: [g.A] } }), 'not-found')
    await expectCode(addPurchase(deps, owner, { sid: g.sid, title: 'х', total: 100, split: { mode: 'equal', keys: [g.A] } }), 'invalid-argument')
    await expectCode(addPurchase(deps, owner, { sid: g.sid, title: 'х', total: 100, split: { mode: 'equal', keys: ['unknown'] } }), 'invalid-argument')
    await expectCode(addPurchase(deps, owner, { sid: g.sid, title: 'х', total: 100, split: { mode: 'amounts', shares: [{ key: g.B, amount: 60 }] } }), 'invalid-argument')
    await expectCode(addPurchase(deps, owner, { sid: g.sid, title: 'х', total: 100, split: { mode: 'amounts', shares: [{ key: g.B, amount: 60 }, { key: g.B, amount: 40 }] } }), 'invalid-argument')
    await expectCode(addPurchase(deps, owner, { sid: g.sid, title: 'х', total: 0, split: { mode: 'equal', keys: [g.B] } }), 'invalid-argument')
    await leaveSociety(deps, zina, { sid: g.sid })
    await expectCode(buy(g, owner, 100, [g.D]), 'invalid-argument')
    expect(await purchases(g.sid)).toHaveLength(0)
  })

  it('платник змінює й скасує; чужий - ні; історія зберігається, борги перераховуються за різницею', async () => {
    const g = await group()
    const { pid } = await buy(g, owner, 900, [g.A, g.B, g.C])
    await expectCode(updatePurchase(deps, olya, { sid: g.sid, pid, title: 'х', total: 100, split: { mode: 'equal', keys: [g.A, g.B] } }), 'permission-denied')
    await expectCode(cancelPurchase(deps, olya, { sid: g.sid, pid }), 'permission-denied')

    // Було: B 300, C 300. Стало: B 450 (лише з Олею), Іван виключений.
    await updatePurchase(deps, owner, { sid: g.sid, pid, title: 'Нова назва', total: 900, split: { mode: 'equal', keys: [g.A, g.B] } })
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 450 })
    const edited = (await purchases(g.sid))[0] as PurchaseDoc
    expect(edited).toMatchObject({ title: 'Нова назва', total: 900, shares: { [g.A]: 450, [g.B]: 450 } })
    expect(edited.history).toHaveLength(1)
    expect(edited.history[0]).toMatchObject({ title: 'Покупка', total: 900, shares: { [g.A]: 300, [g.B]: 300, [g.C]: 300 } })
    // Іван лишається серед тих, хто бачить покупку (зміну не приховати).
    expect(edited.viewerUids).toContain('ivan')

    await cancelPurchase(deps, owner, { sid: g.sid, pid })
    expect(await owed(g.sid)).toEqual({})
    expect(((await purchases(g.sid))[0] as PurchaseDoc).state).toBe('cancelled')
    await expectCode(cancelPurchase(deps, owner, { sid: g.sid, pid }), 'failed-precondition')
    await expectCode(updatePurchase(deps, owner, { sid: g.sid, pid, title: 'х', total: 100, split: { mode: 'equal', keys: [g.A, g.B] } }), 'failed-precondition')
    // Усі записи реєстру: покупка, зміна, скасування.
    expect(new Set((await ledger(g.sid)).map((e) => e.kind))).toEqual(new Set(['purchase', 'purchase.edit', 'purchase.cancel']))
  })
})

describe('взаємозалік', () => {
  it('взаємні борги пари зараховуються одразу', async () => {
    const g = await group()
    await buy(g, olya, 200, [g.A, g.B]) // A винен B 100
    expect(await owed(g.sid)).toEqual({ [`${g.A}>${g.B}`]: 100 })
    await buy(g, owner, 60, [g.A, g.B]) // B винен A 30
    expect(await owed(g.sid)).toEqual({ [`${g.A}>${g.B}`]: 70 })
    expect(await debtDocs(g.sid)).toHaveLength(1)
  })

  it('цикл A → B → C → A схлопується; записи взаємозаліку бачать лише дві сторони ребра', async () => {
    const g = await group()
    await buy(g, owner, 200, [g.A, g.B]) // B винен A 100
    await buy(g, olya, 200, [g.B, g.C]) // C винен B 100
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 100, [`${g.C}>${g.B}`]: 100 })
    await buy(g, ivan, 200, [g.C, g.A]) // A винен C 100: цикл
    expect(await owed(g.sid)).toEqual({})
    expect(await debtDocs(g.sid)).toHaveLength(0)

    const netting = (await ledger(g.sid)).filter((e) => e.kind === 'netting')
    expect(netting).toHaveLength(3)
    expect(netting.every((e) => e.amount === -100)).toBe(true)
    // Запис про ребро B→A бачать лише Оля й власник, а Іван - ні.
    const edge = netting.find((e) => e.from === g.B && e.to === g.A) as LedgerDoc
    expect(edge.viewerUids.sort()).toEqual(['olya', 'owner'])
    expect(edge.viewerUids).not.toContain('ivan')
  })

  it('суми різні: цикл зменшується на найменший борг; баланс кожного незмінний', async () => {
    const g = await group()
    await addPurchase(deps, owner, { sid: g.sid, title: 'а', total: 100, split: { mode: 'amounts', shares: [{ key: g.B, amount: 100 }] } }) // B→A 100
    await addPurchase(deps, olya, { sid: g.sid, title: 'б', total: 50, split: { mode: 'amounts', shares: [{ key: g.C, amount: 50 }] } }) // C→B 50
    await addPurchase(deps, ivan, { sid: g.sid, title: 'в', total: 70, split: { mode: 'amounts', shares: [{ key: g.A, amount: 70 }] } }) // A→C 70
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 50, [`${g.A}>${g.C}`]: 20 })
    const sums = balances(debtsFromEdges([{ from: g.B, to: g.A, amount: 50 }, { from: g.A, to: g.C, amount: 20 }]))
    expect(sums.get(g.A)).toBe(30) // +100 (від B) −70 (C)
  })

  it('ланцюжок A → B → C не скорочується в A → C', async () => {
    const g = await group()
    await buy(g, olya, 200, [g.A, g.B]) // A→B 100
    await buy(g, ivan, 200, [g.B, g.C]) // B→C 100
    expect(await owed(g.sid)).toEqual({ [`${g.A}>${g.B}`]: 100, [`${g.B}>${g.C}`]: 100 })
  })
})

describe('позиція без акаунта й історія', () => {
  it('покупка з «новим членом»: імʼя без акаунта має борг, а після підтвердження участі бачить історію', async () => {
    const g = await group()
    const { keys } = await addSocietyNames(deps, owner, { sid: g.sid, names: ['Тарас'] })
    const taras = keys[0] as string
    await buy(g, owner, 200, [g.A, taras])
    expect(await owed(g.sid)).toEqual({ [`${taras}>${g.A}`]: 100 })
    const before = (await purchases(g.sid))[0] as PurchaseDoc
    expect(before.viewerUids).toEqual(['owner'])

    // Тарас приєднується («це я»): покупка й борг стали видимі й йому.
    const qr = await createSocietyQr(deps, owner, { sid: g.sid })
    const tarasActor: Actor = { uid: 'taras', displayName: 'Тарас' }
    await joinSociety(deps, tarasActor, { token: qr.token, claimKey: taras })
    expect(((await purchases(g.sid))[0] as PurchaseDoc).viewerUids).toContain('taras')
    expect((await debtDocs(g.sid))[0]?.viewerUids).toContain('taras')
    expect((await ledger(g.sid))[0]?.viewerUids).toContain('taras')
    expect(await owed(g.sid)).toEqual({ [`${taras}>${g.A}`]: 100 })
  })
})

describe('повернення боргів', () => {
  it('кредитор відмічає «отримав»: враховується одразу, не більше боргу; чужі не можуть', async () => {
    const g = await group()
    await buy(g, owner, 200, [g.A, g.B]) // B→A 100
    await expectCode(settleReceived(deps, owner, { sid: g.sid, from: g.B, amount: 150 }), 'failed-precondition')
    await expectCode(settleReceived(deps, ivan, { sid: g.sid, from: g.B, amount: 50 }), 'failed-precondition')
    await settleReceived(deps, owner, { sid: g.sid, from: g.B, amount: 40 })
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 60 })
    expect((await settlements(g.sid))[0]).toMatchObject({ via: 'creditor', state: 'confirmed', amount: 40 })
    await settleReceived(deps, owner, { sid: g.sid, from: g.B, amount: 60 })
    expect(await owed(g.sid)).toEqual({})
    await expectCode(settleReceived(deps, outsider, { sid: g.sid, from: g.B, amount: 1 }), 'not-found')
  })

  it('боржник відмічає «я повернув»: запит чекає кредитора, той підтверджує або відхиляє', async () => {
    const g = await group()
    await buy(g, owner, 200, [g.A, g.B])
    await expectCode(settlePaid(deps, olya, { sid: g.sid, to: g.A, amount: 101 }), 'failed-precondition')
    const first = await settlePaid(deps, olya, { sid: g.sid, to: g.A, amount: 60 })
    expect(first.applied).toBe(false)
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 100 })
    const items = await inbox('owner')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'society.settlement', settlementId: first.id, amount: 60, fromNick: 'Оля' })

    // Підтвердити може лише кредитор.
    await expectCode(settleConfirm(deps, olya, { sid: g.sid, id: first.id }), 'permission-denied')
    await expectCode(settleConfirm(deps, ivan, { sid: g.sid, id: first.id }), 'permission-denied')
    await settleConfirm(deps, owner, { sid: g.sid, id: first.id })
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 40 })
    expect(await inbox('owner')).toHaveLength(0)
    await expectCode(settleConfirm(deps, owner, { sid: g.sid, id: first.id }), 'failed-precondition')

    const second = await settlePaid(deps, olya, { sid: g.sid, to: g.A, amount: 40 })
    await settleReject(deps, owner, { sid: g.sid, id: second.id })
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 40 })
    const third = await settlePaid(deps, olya, { sid: g.sid, to: g.A, amount: 10 })
    await expectCode(settleCancel(deps, owner, { sid: g.sid, id: third.id }), 'permission-denied')
    await settleCancel(deps, olya, { sid: g.sid, id: third.id })
    expect((await settlements(g.sid)).map((s) => s.state).sort()).toEqual(['cancelled', 'confirmed', 'rejected'])
    expect(await inbox('owner')).toHaveLength(0)
  })

  it('підтвердження не проходить, якщо борг уже менший (наприклад, зарахований взаємозаліком)', async () => {
    const g = await group()
    await buy(g, owner, 200, [g.A, g.B])
    const request = await settlePaid(deps, olya, { sid: g.sid, to: g.A, amount: 100 })
    await settleReceived(deps, owner, { sid: g.sid, from: g.B, amount: 80 })
    await expectCode(settleConfirm(deps, owner, { sid: g.sid, id: request.id }), 'failed-precondition')
  })

  it('кредитор вийшов із товариства: борг підтверджує той, хто його привів (addedBy)', async () => {
    const { sid, key: A } = await createSociety(deps, owner, { title: 'Клуб', nick: 'Власник' })
    const joinVia = async (from: Actor, actor: Actor, nick: string) => {
      const qr = await createSocietyQr(deps, from, { sid })
      return (await joinSociety(deps, actor, { token: qr.token, nick })).key
    }
    const B = await joinVia(owner, olya, 'Оля')
    const C = await joinVia(olya, ivan, 'Іван') // Івана привела Оля
    const D = await joinVia(owner, zina, 'Зіна')
    await addPurchase(deps, ivan, { sid, title: 'х', total: 200, split: { mode: 'equal', keys: [C, D] } }) // Зіна винна Івану 100
    await leaveSociety(deps, ivan, { sid })

    const request = await settlePaid(deps, zina, { sid, to: C, amount: 100 })
    // Івана привела Оля: підтверджує вона, а не власник товариства.
    expect((await inbox('olya'))[0]).toMatchObject({ settlementId: request.id, fromNick: 'Зіна' })
    expect(await inbox('owner')).toHaveLength(0)
    await expectCode(settleConfirm(deps, owner, { sid, id: request.id }), 'permission-denied')
    await settleConfirm(deps, olya, { sid, id: request.id })
    expect(await owed(sid)).toEqual({})
    expect(A).toBeTruthy()
    expect(B).toBeTruthy()
  })
})

describe('QR повернення', () => {
  async function owedGroup() {
    const g = await group()
    await buy(g, owner, 200, [g.A, g.B]) // B→A 100
    return g
  }

  it('боржник показує QR: кредитор бачить «А передає вам X», підтверджує - борг зменшується, токен одноразовий', async () => {
    const g = await owedGroup()
    const qr = await settleQr(deps, olya, { sid: g.sid, to: g.A, amount: 70 })
    expect(qr.expiresAt).toBe(deps.clock.t + SOCIETY_QR_MINUTES * 60_000)
    // Для QR сповіщення у скриньку кредитора не лягає: він бачить його, відсканувавши.
    expect(await inbox('owner')).toHaveLength(0)

    const preview = await settlePreview(deps, owner, { token: qr.token })
    expect(preview).toMatchObject({ sid: g.sid, societyTitle: 'Будинок', fromNick: 'Оля', amount: 70, id: qr.id })
    await expectCode(settlePreview(deps, ivan, { token: qr.token }), 'permission-denied')
    await expectCode(settleConfirmQr(deps, olya, { token: qr.token }), 'permission-denied')

    await settleConfirmQr(deps, owner, { token: qr.token })
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 30 })
    expect((await settlements(g.sid))[0]).toMatchObject({ via: 'qr', state: 'confirmed', amount: 70 })
    await expectCode(settleConfirmQr(deps, owner, { token: qr.token }), 'not-found')
    await expectCode(settlePreview(deps, owner, { token: qr.token }), 'not-found')
  })

  it('короткоживучий: після строку недійсний, прострочений запит позначається', async () => {
    const g = await owedGroup()
    const qr = await settleQr(deps, olya, { sid: g.sid, to: g.A, amount: 70 })
    deps.clock.t += SOCIETY_QR_MINUTES * 60_000 + 1
    await expectCode(settleConfirmQr(deps, owner, { token: qr.token }), 'not-found')
    await purgeExpiredInvites(deps)
    expect((await settlements(g.sid))[0]?.state).toBe('expired')
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 100 })
  })

  it('суму й сторони бере сервер; QR підтверджується лише скануванням, не запитом за id', async () => {
    const g = await owedGroup()
    const qr = await settleQr(deps, olya, { sid: g.sid, to: g.A, amount: 70 })
    await expectCode(settleConfirm(deps, owner, { sid: g.sid, id: qr.id }), 'failed-precondition')
    await expectCode(settleQr(deps, olya, { sid: g.sid, to: g.A, amount: 101 }), 'failed-precondition')
  })

  it('токен повернення не годиться як запрошення в товариство', async () => {
    const g = await owedGroup()
    const qr = await settleQr(deps, olya, { sid: g.sid, to: g.A, amount: 70 })
    await expectCode(joinSociety(deps, outsider, { token: qr.token, nick: 'Хтось' }), 'not-found')
    expect((await society(g.sid)).memberUids).not.toContain('outsider')
  })
})

describe('прийом повернень: особисте «моє підтвердження не треба»', () => {
  const slotOf = async (g: Group, key: string) => (await society(g.sid)).slots.find((s) => s.key === key)

  it('за замовчуванням підтвердження потрібне; вимкнення особисте й діє лише на надходження цієї людини', async () => {
    const g = await group()
    expect((await slotOf(g, g.A))?.autoAccept).toBeUndefined()
    expect(await setAutoAcceptance(deps, owner, { sid: g.sid, autoAccept: true })).toEqual({ autoAccept: true, applied: 0 })
    expect((await slotOf(g, g.A))?.autoAccept).toBe(true)
    // Інші учасники не зачеплені: згоди решти не потрібно, вони й далі підтверджують.
    expect((await slotOf(g, g.B))?.autoAccept).toBeUndefined()

    await buy(g, owner, 200, [g.A, g.B]) // B → A 100
    await buy(g, olya, 200, [g.B, g.C]) // C → B 100
    // Повернення власнику (він вимкнув) враховується одразу, а повернення Олі (не вимикала) чекає її.
    expect(await settlePaid(deps, olya, { sid: g.sid, to: g.A, amount: 40 })).toMatchObject({ applied: true })
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 60, [`${g.C}>${g.B}`]: 100 })
    const waiting = await settlePaid(deps, ivan, { sid: g.sid, to: g.B, amount: 30 })
    expect(waiting.applied).toBe(false)
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 60, [`${g.C}>${g.B}`]: 100 })
    expect((await inbox('olya'))[0]).toMatchObject({ settlementId: waiting.id, fromNick: 'Іван' })
    // Кредитор бачить сповіщення про те, що враховано автоматично.
    expect((await inbox('owner'))[0]).toMatchObject({ settled: true, amount: 40, fromNick: 'Оля' })
  })

  it('вимкнення зараховує запити, що вже чекали цієї людини, і прибирає їх зі скриньки', async () => {
    const g = await group()
    await buy(g, owner, 300, [g.A, g.B, g.C]) // B,C → A по 100
    const first = await settlePaid(deps, olya, { sid: g.sid, to: g.A, amount: 50 })
    const second = await settlePaid(deps, ivan, { sid: g.sid, to: g.A, amount: 100 })
    expect(await inbox('owner')).toHaveLength(2)
    // Власник вимикає: обидва запити враховуються. Запит Олі на 50 - у межах боргу, Івана на 100 - теж.
    expect(await setAutoAcceptance(deps, owner, { sid: g.sid, autoAccept: true })).toEqual({ autoAccept: true, applied: 2 })
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 50 })
    expect(await inbox('owner')).toHaveLength(0)
    expect((await settlements(g.sid)).filter((s) => [first.id, second.id].includes(s.id)).every((s) => s.state === 'confirmed')).toBe(true)
  })

  it('запит, що став більшим за борг, при вимкненні відхиляється, а не ламає облік', async () => {
    const g = await group()
    await buy(g, owner, 200, [g.A, g.B]) // B → A 100
    const request = await settlePaid(deps, olya, { sid: g.sid, to: g.A, amount: 100 })
    await settleReceived(deps, owner, { sid: g.sid, from: g.B, amount: 80 }) // борг лишився 20
    expect(await setAutoAcceptance(deps, owner, { sid: g.sid, autoAccept: true })).toEqual({ autoAccept: true, applied: 0 })
    expect((await settlements(g.sid)).find((s) => s.id === request.id)?.state).toBe('rejected')
    expect(await owed(g.sid)).toEqual({ [`${g.B}>${g.A}`]: 20 })
  })

  it('увімкнення назад повертає підтвердження; повторний виклик нічого не змінює', async () => {
    const g = await group()
    await setAutoAcceptance(deps, owner, { sid: g.sid, autoAccept: true })
    expect(await setAutoAcceptance(deps, owner, { sid: g.sid, autoAccept: true })).toEqual({ autoAccept: true, applied: 0 })
    expect(await setAutoAcceptance(deps, owner, { sid: g.sid, autoAccept: false })).toEqual({ autoAccept: false, applied: 0 })
    expect((await slotOf(g, g.A))?.autoAccept).toBeUndefined()
    await buy(g, owner, 200, [g.A, g.B])
    expect((await settlePaid(deps, olya, { sid: g.sid, to: g.A, amount: 10 })).applied).toBe(false)
  })

  it('вимкнули всі: це наслідок особистих виборів; новий учасник за замовчуванням підтверджує, вибір решти не переписується', async () => {
    const g = await group()
    for (const actor of [owner, olya, ivan, zina]) await setAutoAcceptance(deps, actor, { sid: g.sid, autoAccept: true })
    const all = (await society(g.sid)).slots.filter((s) => s.status === 'member')
    expect(all.every((s) => s.autoAccept === true)).toBe(true)

    const qr = await createSocietyQr(deps, owner, { sid: g.sid })
    const fresh = await joinSociety(deps, outsider, { token: qr.token, nick: 'Нова' })
    const after = (await society(g.sid)).slots
    expect(after.find((s) => s.key === fresh.key)?.autoAccept).toBeUndefined()
    expect(after.filter((s) => s.autoAccept === true)).toHaveLength(4)
    // Борг перед новою учасницею підтверджує вона сама.
    await addPurchase(deps, outsider, { sid: g.sid, title: 'х', total: 100, split: { mode: 'amounts', shares: [{ key: g.A, amount: 100 }] } })
    expect((await settlePaid(deps, owner, { sid: g.sid, to: fresh.key, amount: 100 })).applied).toBe(false)
  })

  it('борг перед вийшлою позицією підтверджує той, хто її привів, за його налаштуванням', async () => {
    const { sid } = await createSociety(deps, owner, { title: 'Клуб', nick: 'Власник' })
    const via = async (from: Actor, actor: Actor, nick: string) => (await joinSociety(deps, actor, { token: (await createSocietyQr(deps, from, { sid })).token, nick })).key
    const B = await via(owner, olya, 'Оля')
    const C = await via(olya, ivan, 'Іван') // Івана привела Оля
    const D = await via(owner, zina, 'Зіна')
    await addPurchase(deps, ivan, { sid, title: 'х', total: 200, split: { mode: 'equal', keys: [C, D] } }) // D → C 100
    await leaveSociety(deps, ivan, { sid })
    await setAutoAcceptance(deps, owner, { sid, autoAccept: true }) // власник вимкнув, але підтверджує не він
    expect((await settlePaid(deps, zina, { sid, to: C, amount: 40 })).applied).toBe(false)
    await setAutoAcceptance(deps, olya, { sid, autoAccept: true })
    expect((await settlePaid(deps, zina, { sid, to: C, amount: 30 })).applied).toBe(true)
    expect(B).toBeTruthy()
  })

  it('чужий не змінює налаштування; помилкові дані відхиляються', async () => {
    const g = await group()
    await expectCode(setAutoAcceptance(deps, outsider, { sid: g.sid, autoAccept: true }), 'not-found')
    await expectCode(setAutoAcceptance(deps, owner, { sid: g.sid, autoAccept: 'так' }), 'invalid-argument')
    await expectCode(setAutoAcceptance(deps, owner, { sid: 'zzz', autoAccept: true }), 'invalid-argument')
  })
})

describe('зарахування обовʼязків перед власником збору (method offset)', () => {
  const anchor = fromKyiv({ ...kyivParts(T0), d: 1, h: 0, mi: 0, s: 0 })
  const schedule = { period: { kind: 'month' }, anchor, until: null, amounts: [{ from: 0, amount: 100_000 }] }
  const fundOf = async (sid: string, extra: Record<string, unknown> = {}) =>
    (await createFundraiser(deps, owner, fundraiserInput({ societyId: sid, recurring: schedule, ...extra }))).fid
  const fund = async (fid: string) => (await readFundraiser(fid)) as FundraiserDoc
  const payments = (fid: string) => readAll<PaymentDoc>(`fundraisers/${fid}/payments`)

  it('пара: власник збору винен учаснику, а учасник має внести: зараховується мінімум як внесок «з балансу»', async () => {
    const g = await group()
    const fid = await fundOf(g.sid)
    // Оля (B) заплатила за власника (A): A винен B 300 ₴. B має внести 1000 ₴ за поточний період.
    await addPurchase(deps, olya, { sid: g.sid, title: 'Прибирання', total: 60_000, split: { mode: 'amounts', shares: [{ key: g.A, amount: 30_000 }, { key: g.C, amount: 30_000 }] } })
    // A→B 300, C→B 300; цикл через обовʼязок B→A (A) є лише з боргом A→B.
    expect(await owed(g.sid)).toEqual({ [`${g.C}>${g.B}`]: 30_000 })

    const list = await payments(fid)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ method: 'offset', state: 'confirmed', amount: 30_000, donor: 'known', participant: { key: g.B, name: 'Оля' }, receiptCode: null })
    const f = await fund(fid)
    expect(f.totals.collected).toBe(30_000)
    expect(f.totals.byKey[g.B]?.shown).toBe(30_000)
    expect(f.recentPayments[0]?.method).toBe('offset')

    const entries = await ledger(g.sid)
    const offset = entries.find((e) => e.kind === 'offset') as LedgerDoc
    expect(offset).toMatchObject({ from: g.B, to: g.A, amount: -30_000, ref: fid })
    expect(offset.viewerUids.sort()).toEqual(['olya', 'owner'])
    expect(entries.find((e) => e.kind === 'netting')).toMatchObject({ from: g.A, to: g.B, amount: -30_000 })
  })

  it('цикл через третю особу: обовʼязок B → власник, борги власник → C і C → B схлопуються', async () => {
    const g = await group()
    const fid = await fundOf(g.sid)
    // Іван і Зіна свій внесок уже здали готівкою: обовʼязок лишається лише в Олі.
    for (const key of [g.C, g.D]) await addPayment(deps, owner, { fid, amount: 100_000, method: 'cash', donor: 'known', participantKey: key })
    await addPurchase(deps, ivan, { sid: g.sid, title: 'а', total: 50_000, split: { mode: 'amounts', shares: [{ key: g.A, amount: 50_000 }] } }) // A→C
    await addPurchase(deps, olya, { sid: g.sid, title: 'б', total: 50_000, split: { mode: 'amounts', shares: [{ key: g.C, amount: 50_000 }] } }) // C→B
    expect(await owed(g.sid)).toEqual({})
    expect((await payments(fid)).filter((p) => p.method === 'offset').map((p) => [p.participant?.key, p.amount])).toEqual([[g.B, 50_000]])
    // Третя особа бачить лише свої ребра, не бачачи обовʼязок B.
    const offset = (await ledger(g.sid)).find((e) => e.kind === 'offset') as LedgerDoc
    expect(offset.viewerUids).not.toContain('ivan')
  })

  it('зарахування зменшує обовʼязок: наступного разу покривається лише залишок', async () => {
    const g = await group()
    const fid = await fundOf(g.sid)
    await addPurchase(deps, olya, { sid: g.sid, title: 'а', total: 60_000, split: { mode: 'amounts', shares: [{ key: g.A, amount: 60_000 }] } })
    await addPurchase(deps, olya, { sid: g.sid, title: 'б', total: 70_000, split: { mode: 'amounts', shares: [{ key: g.A, amount: 70_000 }] } })
    // Обовʼязок B → A 1000 ₴: покрито 600 + 400 (залишок), решта боргу A → B лишилась.
    expect((await payments(fid)).map((p) => p.amount).sort((a, b) => a - b)).toEqual([40_000, 60_000])
    expect(await owed(g.sid)).toEqual({ [`${g.A}>${g.B}`]: 30_000 })
    expect((await fund(fid)).totals.byKey[g.B]?.shown).toBe(100_000)
  })

  it('звичайний збір без періодичності обовʼязків не створює', async () => {
    const g = await group()
    const { fid } = await createFundraiser(deps, owner, fundraiserInput({ societyId: g.sid }))
    await addPurchase(deps, olya, { sid: g.sid, title: 'а', total: 60_000, split: { mode: 'amounts', shares: [{ key: g.A, amount: 60_000 }] } })
    expect(await owed(g.sid)).toEqual({ [`${g.A}>${g.B}`]: 60_000 })
    expect(await payments(fid)).toHaveLength(0)
  })

  it('власник збору поза товариством: нікому нараховувати, зарахувань немає', async () => {
    const g = await group()
    const fid = await fundOf(g.sid)
    await leaveSociety(deps, owner, { sid: g.sid })
    await addPurchase(deps, olya, { sid: g.sid, title: 'а', total: 60_000, split: { mode: 'amounts', shares: [{ key: g.C, amount: 60_000 }] } })
    expect(await payments(fid)).toHaveLength(0)
  })

  it('повторний взаємозалік (з часом, нові періоди): борги були до збору, зарахування настає при перерахунку', async () => {
    const g = await group()
    await addPurchase(deps, olya, { sid: g.sid, title: 'а', total: 60_000, split: { mode: 'amounts', shares: [{ key: g.A, amount: 60_000 }] } }) // A→B
    const fid = await fundOf(g.sid)
    expect(await owed(g.sid)).toEqual({ [`${g.A}>${g.B}`]: 60_000 })
    await netSociety(deps, ivan, { sid: g.sid })
    expect(await owed(g.sid)).toEqual({})
    expect((await payments(fid))[0]).toMatchObject({ method: 'offset', amount: 60_000 })
    // Повторний виклик нічого не змінює.
    await netSociety(deps, ivan, { sid: g.sid })
    expect(await payments(fid)).toHaveLength(1)
    await expectCode(netSociety(deps, outsider, { sid: g.sid }), 'not-found')
  })

  it('звичайні внески в збір теж зменшують обовʼязок', async () => {
    const g = await group()
    const fid = await fundOf(g.sid)
    await addPayment(deps, owner, { fid, amount: 100_000, method: 'cash', donor: 'known', participantKey: g.B })
    await addPurchase(deps, olya, { sid: g.sid, title: 'а', total: 60_000, split: { mode: 'amounts', shares: [{ key: g.A, amount: 60_000 }] } })
    // Обовʼязок B уже закритий готівкою: зараховувати нічого, борг A → B лишається.
    expect(await owed(g.sid)).toEqual({ [`${g.A}>${g.B}`]: 60_000 })
    expect((await payments(fid)).filter((p) => p.method === 'offset')).toHaveLength(0)
  })
})
