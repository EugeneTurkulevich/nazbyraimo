import { randomBytes } from 'node:crypto'
import { logger } from 'firebase-functions/logger'
import { FieldValue, type Transaction } from 'firebase-admin/firestore'
import {
  MAX_SOCIETY_SLOTS,
  SOCIETY_QR_MINUTES,
  addDebt,
  applyPayment,
  buildLedger,
  acceptSettingSchema,
  confirmationNeeded,
  debtBetween,
  edgeKey,
  formatUah,
  isSharedFund,
  netBetween,
  netCyclesWithDues,
  purchaseCancelSchema,
  purchaseEdges,
  purchaseInputSchema,
  purchaseUpdateSchema,
  responsibleSlot,
  setAutoAccept,
  settlePaidSchema,
  settleReceivedSchema,
  settleResolveSchema,
  settleTokenSchema,
  sharesValid,
  slotOfUid,
  societyIdSchema,
  splitEqual,
  toPaymentSummary,
  upsertRecentPayment,
  type DebtDoc,
  type Debts,
  type FundraiserDoc,
  type InboxDoc,
  type LedgerDoc,
  type LedgerKind,
  type PaymentDoc,
  type PurchaseDoc,
  type PurchaseInput,
  type SettlementDoc,
  type SettlementPreview,
  type SocietyDoc,
  type SocietyInviteDoc,
  type SocietySlot,
} from '@zbyraika/shared'
import { fail, fundraiserRef, parse, rateLimit, writeFundraiser, writeJournal, type Actor, type Deps } from './core'
import { paymentRef } from './payments'
import { findSharedFund, sharedWithExpense, sharedWithTransfer } from './shared-fund'
import { inboxRef, inviteRef, loadSociety, saveSociety, societyRef } from './society-core'

const MINUTE = 60_000
const HOUR = 3_600_000
/** Скільки документів боргів читаємо за транзакцію (запобіжник для дуже великих товариств). */
const MAX_DEBT_DOCS = 3000
const MAX_HISTORY = 30
const BATCH = 400

const purchaseRef = (deps: Deps, sid: string, id: string) => deps.db.doc(`societies/${sid}/purchases/${id}`)
const debtRef = (deps: Deps, sid: string, id: string) => deps.db.doc(`societies/${sid}/debts/${id}`)
const settlementRef = (deps: Deps, sid: string, id: string) => deps.db.doc(`societies/${sid}/settlements/${id}`)
const newToken = (): string => randomBytes(18).toString('base64url')

// ---------- Люди й видимість ----------

const uidOf = (society: SocietyDoc, key: string): string | null => {
  const slot = society.slots.find((s) => s.key === key)
  return slot?.status === 'member' && slot.uid ? slot.uid : null
}

/** Акаунти, що бачать запис про ці позиції (позиції без акаунта нічого не бачать, доки не підтвердять участь). */
const viewersOf = (society: SocietyDoc, keys: string[]): string[] => [...new Set(keys.flatMap((key) => uidOf(society, key) ?? []))]

/** Акаунт, що підтверджує повернення боргу цій позиції (розділ 18.6; правило - `responsibleSlot` у `shared`). */
export const responsibleUid = (society: SocietyDoc, key: string): string | null => responsibleSlot(society.slots, key)?.uid ?? null

const nickOf = (society: SocietyDoc, key: string): string => society.slots.find((s) => s.key === key)?.nick ?? '?'

// ---------- Реєстр боргів ----------

async function loadDebts(tx: Transaction, deps: Deps, sid: string): Promise<Debts> {
  const snap = await tx.get(deps.db.collection(`societies/${sid}/debts`).limit(MAX_DEBT_DOCS))
  // Неповний граф дав би хибний взаємозалік: краще відмовити, ніж порахувати неправильно.
  if (snap.size >= MAX_DEBT_DOCS) throw fail('resource-exhausted', 'У товаристві надто багато боргів для автоматичного взаємозаліку. Зверніться до розробника')
  const debts: Debts = new Map()
  for (const doc of snap.docs) {
    const d = doc.data() as DebtDoc
    if (d.net > 0) addDebt(debts, d.lo, d.hi, d.net)
    else if (d.net < 0) addDebt(debts, d.hi, d.lo, -d.net)
  }
  return debts
}

const pairIds = (debts: Debts): Set<string> => {
  const ids = new Set<string>()
  for (const key of debts.keys()) {
    const [from = '', to = ''] = key.split('>')
    ids.add(from < to ? `${from}__${to}` : `${to}__${from}`)
  }
  return ids
}

/** Пише лише ті пари, чий чистий борг змінився. */
function persistDebts(tx: Transaction, deps: Deps, society: SocietyDoc, before: Debts, after: Debts, now: number): void {
  for (const id of new Set([...pairIds(before), ...pairIds(after)])) {
    const [lo = '', hi = ''] = id.split('__')
    const was = netBetween(before, lo, hi)
    const net = netBetween(after, lo, hi)
    if (was === net) continue
    if (net === 0) tx.delete(debtRef(deps, society.id, id))
    else {
      const doc: DebtDoc = { id, sid: society.id, lo, hi, net, keys: [lo, hi], viewerUids: viewersOf(society, [lo, hi]), updatedAt: now }
      tx.set(debtRef(deps, society.id, id), doc)
    }
  }
}

export interface LedgerInput {
  kind: LedgerKind
  /** Борг `from` → `to` змінюється на `amount` (від'ємна - зменшується). */
  from: string
  to: string
  amount: number
  title: string
  ref: string | null
}

/** Борги товариства й збори на ньому: усе, що потрібно для зміни боргів і взаємозаліку (читається до записів). */
export interface BalanceState {
  debts: Debts
  funds: FundraiserDoc[]
}

export async function loadBalance(tx: Transaction, deps: Deps, society: SocietyDoc): Promise<BalanceState> {
  const [debts, snaps] = await Promise.all([loadDebts(tx, deps, society.id), Promise.all(society.attachments.map((a) => tx.get(fundraiserRef(deps.db, a.id))))])
  const funds = snaps.flatMap((snap) => (snap.exists ? [snap.data() as FundraiserDoc] : [])).filter((f) => f.societyId === society.id)
  return { debts, funds }
}

/** Записує збір, змінений витратою чи передачею, і оновлює його в `state`, щоб наступні зміни в транзакції бачили свіжий стан. */
function updateFund(tx: Transaction, deps: Deps, state: BalanceState, next: FundraiserDoc): void {
  const written = writeFundraiser(tx, deps, next)
  state.funds = state.funds.map((f) => (f.id === written.id ? written : f))
}

interface Due {
  fid: string
  from: string
  to: string
  amount: number
}

/**
 * Обовʼязки учасників періодичних зборів на товаристві перед власником збору (розділ 18.5): те, що вони мали внести
 * за завершені періоди й поточний. Власник збору має бути учасником товариства: інакше обовʼязок нікому «нараховувати».
 */
export function duesOf(funds: FundraiserDoc[], society: SocietyDoc, now: number): Due[] {
  const out: Due[] = []
  for (const f of funds) {
    if (f.status !== 'active' || !f.recurring || f.audience?.kind !== 'list') continue
    const owner = society.slots.find((slot) => slot.status === 'member' && slot.uid === f.ownerUid)
    if (!owner) continue
    for (const item of f.audience.items) {
      if (item.key === owner.key) continue
      const slot = society.slots.find((candidate) => candidate.key === item.key)
      if (!slot || slot.status === 'left') continue
      const entry = f.totals.byKey[item.key]
      const credit = (entry?.shown ?? 0) + (entry?.hidden ?? 0)
      const ledger = buildLedger(f.recurring, item.key, credit, now)
      const amount = ledger.debt + ledger.pending
      if (amount > 0) out.push({ fid: f.id, from: item.key, to: owner.key, amount })
    }
  }
  return out
}

/**
 * Єдиний шлях зміни боргів: застосовує зміни, автоматично зводить цикли (разом з обовʼязками перед власниками
 * зборів) і пише реєстр. Якщо зарахування покрило обовʼязок, у збір записується внесок зі способом `offset`.
 * Читання (`loadBalance`) мали бути зроблені раніше.
 */
export function changeDebts(tx: Transaction, deps: Deps, society: SocietyDoc, state: BalanceState, changes: LedgerInput[], now: number, actorUid: string): void {
  const { debts } = state
  const before = new Map(debts)
  for (const change of changes) addDebt(debts, change.from, change.to, change.amount)

  const dues = duesOf(state.funds, society, now)
  const dueMap: Debts = new Map()
  for (const due of dues) dueMap.set(edgeKey(due.from, due.to), (dueMap.get(edgeKey(due.from, due.to)) ?? 0) + due.amount)
  const net = netCyclesWithDues(debts, dueMap)

  const entries: LedgerInput[] = [...changes]
  for (const edge of net.real) entries.push({ kind: 'netting', from: edge.from, to: edge.to, amount: -edge.amount, title: 'Взаємозалік', ref: null })

  // Покритий обовʼязок = внесок у збір «з балансу»; кілька зборів одного власника покриваються по черзі.
  const funds = new Map(state.funds.map((f) => [f.id, f]))
  for (const edge of net.dues) {
    let left = edge.amount
    for (const due of dues.filter((d) => d.from === edge.from && d.to === edge.to)) {
      if (left <= 0) break
      const f = funds.get(due.fid)
      if (!f) continue
      const take = Math.min(left, due.amount)
      left -= take
      const pid = deps.db.collection(`fundraisers/${f.id}/payments`).doc().id
      const nick = society.slots.find((slot) => slot.key === edge.from)?.nick ?? '?'
      const payment: PaymentDoc = {
        id: pid,
        ownerUid: f.ownerUid,
        amount: take,
        method: 'offset',
        state: 'confirmed',
        donor: 'known',
        participant: { key: edge.from, name: nick },
        note: 'Зарахування з балансу товариства',
        bankItemId: null,
        receiptCode: null,
        paidAt: now,
        createdAt: now,
        updatedAt: now,
      }
      tx.set(paymentRef(deps, f.id, pid), payment)
      writeJournal(tx, deps, f, actorUid, 'payment.add', pid, `Зарахування з балансу товариства: ${nick}, ${formatUah(take)}`, { amount: take, method: 'offset', society: society.id })
      funds.set(f.id, { ...f, totals: applyPayment(f.totals, payment, 1), recentPayments: upsertRecentPayment(f.recentPayments, toPaymentSummary(payment)) })
      entries.push({ kind: 'offset', from: edge.from, to: edge.to, amount: -take, title: f.title, ref: f.id })
    }
  }
  for (const f of funds.values()) if (f !== state.funds.find((candidate) => candidate.id === f.id)) writeFundraiser(tx, deps, f)

  persistDebts(tx, deps, society, before, debts, now)
  for (const entry of entries) {
    const ref = deps.db.collection(`societies/${society.id}/ledger`).doc()
    const doc: LedgerDoc = { id: ref.id, sid: society.id, ...entry, at: now, keys: [entry.from, entry.to], viewerUids: viewersOf(society, [entry.from, entry.to]) }
    tx.set(ref, doc)
  }
}

// ---------- Покупки ----------

function resolveShares(society: SocietyDoc, payerKey: string, input: PurchaseInput): Record<string, number> {
  let shares: Record<string, number>
  if (input.split.mode === 'equal') {
    const equal = splitEqual(input.total, input.split.keys, payerKey)
    if (!equal) throw fail('invalid-argument', 'Оберіть, на кого поділити покупку')
    shares = equal
  } else {
    shares = {}
    for (const { key, amount } of input.split.shares) {
      if (key in shares) throw fail('invalid-argument', 'Одна людина вказана двічі')
      shares[key] = amount
    }
  }
  for (const key of Object.keys(shares)) if (shares[key] === 0) delete shares[key]
  const known = new Set(society.slots.filter((s) => s.status !== 'left').map((s) => s.key))
  if (Object.keys(shares).some((key) => !known.has(key))) throw fail('invalid-argument', 'Серед учасників покупки є людина, якої немає в товаристві')
  if (!sharesValid(input.total, shares)) throw fail('invalid-argument', 'Частки мають давати загальну суму покупки')
  if (!Object.keys(shares).some((key) => key !== payerKey)) throw fail('invalid-argument', 'Додайте хоча б одну людину, крім себе: інакше боргу не виникає')
  return shares
}

const keysOf = (payerKey: string, shares: Record<string, number>): string[] => [...new Set([payerKey, ...Object.keys(shares)])]

/** Платник витрати спільного збору: за замовчуванням той, хто вносить; можна внести й за іншого (він має бути в товаристві). */
function payerOf(society: SocietyDoc, mineKey: string, wanted: string | undefined): string {
  const key = wanted ?? mineKey
  if (!society.slots.some((slot) => slot.key === key && slot.status !== 'left')) throw fail('invalid-argument', 'Платника немає в товаристві')
  return key
}

/**
 * Нова покупка: платник - учасник, що вносить її. Боржник нічого не приймає й не оскаржує (рішення власника).
 * З `fid` це витрата спільного збору товариства (розділ 21): платником може бути й інший учасник, а збір дописує свій
 * стан (позиції кожного, підсумки) в тій самій транзакції.
 */
export async function addPurchase(deps: Deps, actor: Actor, raw: unknown): Promise<{ pid: string }> {
  const input = parse(purchaseInputSchema, raw)
  await rateLimit(deps, actor.uid, 'purchase', 120, HOUR)
  const pid = deps.db.collection(`societies/${input.sid}/purchases`).doc().id
  await deps.db.runTransaction(async (tx) => {
    const { society, mine } = await loadSociety(tx, deps, input.sid, actor)
    const state = await loadBalance(tx, deps, society)
    if (!input.fid && input.payerKey && input.payerKey !== mine.key) throw fail('invalid-argument', 'Платника можна вказати лише для витрати спільного збору')
    const fund = input.fid ? findSharedFund(state.funds, society, input.fid, { active: true }) : null
    const payerKey = fund ? payerOf(society, mine.key, input.payerKey) : mine.key
    const shares = resolveShares(society, payerKey, input)
    const now = deps.now()
    // Той, хто вніс, бачить запис, навіть коли платник інший і його немає в поділі.
    const keys = [...new Set([...keysOf(payerKey, shares), mine.key])]
    const purchase: PurchaseDoc = {
      id: pid,
      sid: society.id,
      title: input.title,
      payerKey,
      total: input.total,
      shares,
      keys,
      viewerUids: viewersOf(society, keys),
      paidAt: input.paidAt ?? now,
      state: 'active',
      ...(fund ? { fid: fund.id } : {}),
      history: [],
      createdByUid: actor.uid,
      createdAt: now,
      updatedAt: now,
    }
    if (fund) {
      writeJournal(tx, deps, fund, actor.uid, 'expense.add', pid, `Додано витрату «${purchase.title}» ${formatUah(purchase.total)}: заплатив(ла) ${nickOf(society, payerKey)}`, { amount: purchase.total, payerKey })
      updateFund(tx, deps, state, sharedWithExpense(fund, society, purchase, 1))
    }
    changeDebts(tx, deps, society, state, purchaseEdges(payerKey, shares).map((e) => ({ kind: 'purchase', from: e.from, to: e.to, amount: e.amount, title: input.title, ref: pid })), now, actor.uid)
    tx.set(purchaseRef(deps, society.id, pid), purchase)
  })
  return { pid }
}

/**
 * Змінити чи скасувати покупку може той, хто її вніс як платник. У витраті спільного збору - ще й той, хто її записав
 * (платник міг бути без акаунта чи не відкривати застосунок).
 */
async function loadEditablePurchase(tx: Transaction, deps: Deps, society: SocietyDoc, mine: SocietySlot, actor: Pick<Actor, 'uid'>, pid: string): Promise<PurchaseDoc> {
  const snap = await tx.get(purchaseRef(deps, society.id, pid))
  if (!snap.exists) throw fail('not-found', 'Покупку не знайдено')
  const purchase = snap.data() as PurchaseDoc
  const allowed = purchase.payerKey === mine.key || (Boolean(purchase.fid) && purchase.createdByUid === actor.uid)
  if (!allowed) throw fail('permission-denied', purchase.fid ? 'Змінити чи скасувати витрату може той, хто заплатив, або той, хто її записав' : 'Змінити чи скасувати покупку може лише той, хто її вніс')
  if (purchase.state === 'cancelled') throw fail('failed-precondition', 'Покупку скасовано')
  return purchase
}

const revisionOf = (purchase: PurchaseDoc, byUid: string, at: number) => ({ at, byUid, title: purchase.title, total: purchase.total, shares: purchase.shares, paidAt: purchase.paidAt })

/** Зміна покупки: борги перераховуються за різницею часток, попередня редакція лишається в історії. Платника змінити не можна. */
export async function updatePurchase(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const input = parse(purchaseUpdateSchema, raw)
  await rateLimit(deps, actor.uid, 'purchase', 120, HOUR)
  await deps.db.runTransaction(async (tx) => {
    const { society, mine } = await loadSociety(tx, deps, input.sid, actor)
    const purchase = await loadEditablePurchase(tx, deps, society, mine, actor, input.pid)
    if ((input.payerKey && input.payerKey !== purchase.payerKey) || (input.fid && input.fid !== (purchase.fid ?? undefined))) {
      throw fail('invalid-argument', 'Платника й збір змінити не можна: скасуйте витрату й додайте нову')
    }
    const payerKey = purchase.payerKey
    const shares = resolveShares(society, payerKey, input)
    const state = await loadBalance(tx, deps, society)
    const fund = purchase.fid ? findSharedFund(state.funds, society, purchase.fid, { active: true }) : null
    const now = deps.now()
    const changes: LedgerInput[] = []
    for (const key of new Set([...Object.keys(purchase.shares), ...Object.keys(shares)])) {
      if (key === payerKey) continue
      const delta = (shares[key] ?? 0) - (purchase.shares[key] ?? 0)
      if (delta !== 0) changes.push({ kind: 'purchase.edit', from: key, to: payerKey, amount: delta, title: input.title, ref: purchase.id })
    }
    // Хто вже був у покупці, лишається серед тих, хто її бачить: інакше зміна «розчинилась» би непомітно.
    const keys = [...new Set([...purchase.keys, ...keysOf(payerKey, shares), mine.key])]
    const next: PurchaseDoc = {
      ...purchase,
      title: input.title,
      total: input.total,
      shares,
      keys,
      viewerUids: viewersOf(society, keys),
      paidAt: input.paidAt ?? purchase.paidAt,
      history: [...purchase.history, revisionOf(purchase, actor.uid, now)].slice(-MAX_HISTORY),
      updatedAt: now,
    }
    if (fund) {
      writeJournal(tx, deps, fund, actor.uid, 'expense.update', purchase.id, `Змінено витрату «${next.title}»: ${formatUah(next.total)}`, { amount: next.total })
      updateFund(tx, deps, state, sharedWithExpense(sharedWithExpense(fund, society, purchase, -1), society, next, 1))
    }
    changeDebts(tx, deps, society, state, changes, now, actor.uid)
    tx.set(purchaseRef(deps, society.id, purchase.id), next)
  })
  return { ok: true }
}

/** Скасування покупки: усі її борги знімаються, запис лишається з позначкою. */
export async function cancelPurchase(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const input = parse(purchaseCancelSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const { society, mine } = await loadSociety(tx, deps, input.sid, actor)
    const purchase = await loadEditablePurchase(tx, deps, society, mine, actor, input.pid)
    const state = await loadBalance(tx, deps, society)
    const fund = purchase.fid ? findSharedFund(state.funds, society, purchase.fid, { active: true }) : null
    const now = deps.now()
    const changes = purchaseEdges(purchase.payerKey, purchase.shares).map((e): LedgerInput => ({ kind: 'purchase.cancel', from: e.from, to: e.to, amount: -e.amount, title: purchase.title, ref: purchase.id }))
    if (fund) {
      writeJournal(tx, deps, fund, actor.uid, 'expense.reject', purchase.id, `Витрату «${purchase.title}» ${formatUah(purchase.total)} скасовано`, { amount: purchase.total })
      updateFund(tx, deps, state, sharedWithExpense(fund, society, purchase, -1))
    }
    changeDebts(tx, deps, society, state, changes, now, actor.uid)
    tx.set(purchaseRef(deps, society.id, purchase.id), { ...purchase, state: 'cancelled', history: [...purchase.history, revisionOf(purchase, actor.uid, now)].slice(-MAX_HISTORY), updatedAt: now })
  })
  return { ok: true }
}

// ---------- Повернення боргів ----------

function settlementDoc(society: SocietyDoc, id: string, input: Pick<SettlementDoc, 'from' | 'to' | 'amount' | 'via'> & { fid?: string }, actor: Pick<Actor, 'uid'>, now: number, expiresAt: number | null): SettlementDoc {
  const responsible = responsibleUid(society, input.to)
  const { fid, ...rest } = input
  return {
    id,
    sid: society.id,
    ...rest,
    ...(fid ? { fid } : {}),
    state: 'pending',
    createdByUid: actor.uid,
    responsibleUid: responsible,
    keys: [input.from, input.to],
    viewerUids: [...new Set([...viewersOf(society, [input.from]), ...(responsible ? [responsible] : [])])],
    expiresAt,
    createdAt: now,
    resolvedAt: null,
  }
}

const settlementInboxId = (id: string) => `st_${id}`

/**
 * Враховує повернення: борг зменшується (не більше поточного), взаємозалік перераховується. Передача грошей у межах
 * спільного збору (`fid`) не обмежена боргом: це може бути внесок наперед, тоді борг виникає в протилежний бік; збір
 * дописує свою позицію відправника й отримувача.
 */
function applySettlement(tx: Transaction, deps: Deps, society: SocietyDoc, state: BalanceState, st: SettlementDoc, now: number, actorUid: string): SettlementDoc {
  if (!st.fid && st.amount > debtBetween(state.debts, st.from, st.to)) throw fail('failed-precondition', 'Поточний борг менший за цю суму: можливо, його вже зараховано. Створіть запит знову')
  const fund = st.fid ? state.funds.find((f) => f.id === st.fid) : undefined
  if (fund && isSharedFund(fund)) {
    writeJournal(tx, deps, fund, actorUid, 'payment.add', st.id, `Передача грошей: ${nickOf(society, st.from)} → ${nickOf(society, st.to)}, ${formatUah(st.amount)}`, { amount: st.amount, from: st.from, to: st.to })
    updateFund(tx, deps, state, sharedWithTransfer(fund, society, st, 1))
  }
  changeDebts(tx, deps, society, state, [{ kind: 'settlement', from: st.from, to: st.to, amount: -st.amount, title: 'Повернення боргу', ref: st.id }], now, actorUid)
  const done: SettlementDoc = { ...st, state: 'confirmed', resolvedAt: now }
  tx.set(settlementRef(deps, society.id, st.id), done)
  return done
}

const requestInbox = (society: SocietyDoc, st: SettlementDoc, now: number, settled = false): InboxDoc => ({
  id: settlementInboxId(st.id),
  kind: 'society.settlement',
  sid: society.id,
  title: society.title,
  fromNick: nickOf(society, st.from),
  settlementId: st.id,
  amount: st.amount,
  ...(settled ? { settled: true } : {}),
  createdAt: now,
})

/** Кредитор відмічає «отримав X»: це зменшує лише його власну вимогу, тож враховується одразу. */
export async function settleReceived(deps: Deps, actor: Actor, raw: unknown): Promise<{ id: string }> {
  const input = parse(settleReceivedSchema, raw)
  await rateLimit(deps, actor.uid, 'settle', 120, HOUR)
  const id = deps.db.collection(`societies/${input.sid}/settlements`).doc().id
  await deps.db.runTransaction(async (tx) => {
    const { society, mine } = await loadSociety(tx, deps, input.sid, actor)
    if (!society.slots.some((s) => s.key === input.from) || input.from === mine.key) throw fail('invalid-argument', 'Оберіть боржника')
    const state = await loadBalance(tx, deps, society)
    const fund = input.fid ? findSharedFund(state.funds, society, input.fid, { active: true }) : null
    const now = deps.now()
    applySettlement(tx, deps, society, state, settlementDoc(society, id, { from: input.from, to: mine.key, amount: input.amount, via: 'creditor', ...(fund ? { fid: fund.id } : {}) }, actor, now, null), now, actor.uid)
  })
  return { id }
}

/**
 * Боржник відмічає «я повернув X». Із підтвердженнями - це запит, що чекає кредитора (для позиції без акаунта - того, хто її
 * додав); без підтверджень (рішення власника) - враховується одразу, кредитор лише бачить сповіщення.
 */
export async function settlePaid(deps: Deps, actor: Actor, raw: unknown): Promise<{ id: string; applied: boolean }> {
  const input = parse(settlePaidSchema, raw)
  await rateLimit(deps, actor.uid, 'settle', 120, HOUR)
  const id = deps.db.collection(`societies/${input.sid}/settlements`).doc().id
  let applied = false
  await deps.db.runTransaction(async (tx) => {
    applied = false
    const { society, mine } = await loadSociety(tx, deps, input.sid, actor)
    if (!society.slots.some((s) => s.key === input.to) || input.to === mine.key) throw fail('invalid-argument', 'Оберіть, кому ви повернули')
    const state = await loadBalance(tx, deps, society)
    const fund = input.fid ? findSharedFund(state.funds, society, input.fid, { active: true }) : null
    const debt = debtBetween(state.debts, mine.key, input.to)
    if (!fund && input.amount > debt) throw fail('failed-precondition', 'Сума більша за ваш борг цій людині')
    const now = deps.now()
    const st = settlementDoc(society, id, { from: mine.key, to: input.to, amount: input.amount, via: 'debtor', ...(fund ? { fid: fund.id } : {}) }, actor, now, null)
    // Підтвердження потрібне, доки той, хто підтверджує, сам не вимкнув «моє підтвердження не треба» (розділ 18.7).
    // Внесок наперед (більше за борг) у спільному зборі підтверджується завжди: інакше можна було б «нарахувати» борг тому, хто не погоджувався.
    if (confirmationNeeded(society.slots, input.to) || (fund !== null && input.amount > debt)) {
      if (!st.responsibleUid) throw fail('failed-precondition', 'Немає кому підтвердити повернення')
      tx.set(settlementRef(deps, society.id, id), st)
      tx.set(inboxRef(deps, st.responsibleUid, settlementInboxId(id)), requestInbox(society, st, now))
      return
    }
    applySettlement(tx, deps, society, state, st, now, actor.uid)
    applied = true
    if (st.responsibleUid) tx.set(inboxRef(deps, st.responsibleUid, settlementInboxId(id)), requestInbox(society, st, now, true))
  })
  return { id, applied }
}

/** Основний шлях (рішення власника): боржник показує QR цього повернення. Токен одноразовий і короткоживучий. */
export async function settleQr(deps: Deps, actor: Actor, raw: unknown): Promise<{ id: string; token: string; expiresAt: number }> {
  const input = parse(settlePaidSchema, raw)
  await rateLimit(deps, actor.uid, 'settleQr', 60, HOUR)
  const id = deps.db.collection(`societies/${input.sid}/settlements`).doc().id
  const token = newToken()
  const expiresAt = deps.now() + SOCIETY_QR_MINUTES * MINUTE
  await deps.db.runTransaction(async (tx) => {
    const { society, mine } = await loadSociety(tx, deps, input.sid, actor)
    if (!society.slots.some((s) => s.key === input.to) || input.to === mine.key) throw fail('invalid-argument', 'Оберіть, кому ви повертаєте')
    const state = await loadBalance(tx, deps, society)
    const fund = input.fid ? findSharedFund(state.funds, society, input.fid, { active: true }) : null
    if (!fund && input.amount > debtBetween(state.debts, mine.key, input.to)) throw fail('failed-precondition', 'Сума більша за ваш борг цій людині')
    const now = deps.now()
    const st = settlementDoc(society, id, { from: mine.key, to: input.to, amount: input.amount, via: 'qr', ...(fund ? { fid: fund.id } : {}) }, actor, now, expiresAt)
    if (!st.responsibleUid) throw fail('failed-precondition', 'Немає кому підтвердити повернення')
    const invite: SocietyInviteDoc = {
      id: token,
      sid: society.id,
      kind: 'settle',
      key: id,
      targetUid: st.responsibleUid,
      emailHash: null,
      emailMask: null,
      expiresAt,
      createdByUid: actor.uid,
      createdByKey: mine.key,
      createdAt: now,
    }
    tx.set(settlementRef(deps, society.id, id), st)
    tx.set(inviteRef(deps, token), invite)
  })
  return { id, token, expiresAt }
}

async function readToken(tx: Transaction, deps: Deps, actor: Actor, token: string): Promise<{ invite: SocietyInviteDoc; society: SocietyDoc; st: SettlementDoc }> {
  const inviteSnap = await tx.get(inviteRef(deps, token))
  const invite = inviteSnap.exists ? (inviteSnap.data() as SocietyInviteDoc) : null
  if (!invite || invite.kind !== 'settle' || !invite.key || (invite.expiresAt !== null && invite.expiresAt <= deps.now())) throw fail('not-found', 'QR недійсний або застарів')
  const { society } = await loadSociety(tx, deps, invite.sid, actor)
  const stSnap = await tx.get(settlementRef(deps, invite.sid, invite.key))
  const st = stSnap.exists ? (stSnap.data() as SettlementDoc) : null
  if (!st || st.state !== 'pending') throw fail('not-found', 'QR недійсний або вже використаний')
  // Суму й сторони бере сервер зі свого запису, а не з QR; підтвердити може лише акаунт кредитора.
  if (responsibleUid(society, st.to) !== actor.uid) throw fail('permission-denied', 'Цей QR адресований не вам')
  return { invite, society, st }
}

/** Що бачить кредитор, відсканувавши QR: «А передає вам X ₴». */
export async function settlePreview(deps: Deps, actor: Actor, raw: unknown): Promise<SettlementPreview> {
  const { token } = parse(settleTokenSchema, raw)
  return deps.db.runTransaction(async (tx) => {
    const { society, st } = await readToken(tx, deps, actor, token)
    return { id: st.id, sid: society.id, societyTitle: society.title, fromNick: nickOf(society, st.from), amount: st.amount, expiresAt: st.expiresAt }
  })
}

/** Кредитор порахував гроші й підтверджує QR: повернення враховується, токен гасне. */
export async function settleConfirmQr(deps: Deps, actor: Actor, raw: unknown): Promise<{ sid: string }> {
  const { token } = parse(settleTokenSchema, raw)
  return deps.db.runTransaction(async (tx) => {
    const { society, invite, st } = await readToken(tx, deps, actor, token)
    const state = await loadBalance(tx, deps, society)
    applySettlement(tx, deps, society, state, st, deps.now(), actor.uid)
    tx.delete(inviteRef(deps, invite.id))
    return { sid: society.id }
  })
}

async function loadPending(tx: Transaction, deps: Deps, actor: Actor, sid: string, id: string) {
  const { society, mine } = await loadSociety(tx, deps, sid, actor)
  const snap = await tx.get(settlementRef(deps, sid, id))
  if (!snap.exists) throw fail('not-found', 'Запит не знайдено')
  const st = snap.data() as SettlementDoc
  if (st.state !== 'pending') throw fail('failed-precondition', 'Запит уже розглянуто')
  return { society, mine, st }
}

/** Кредитор підтверджує запит боржника «я повернув». */
export async function settleConfirm(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { sid, id } = parse(settleResolveSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const { society, st } = await loadPending(tx, deps, actor, sid, id)
    if (responsibleUid(society, st.to) !== actor.uid) throw fail('permission-denied', 'Підтвердити може лише той, кому повернули')
    if (st.via === 'qr') throw fail('failed-precondition', 'Цей запит підтверджується скануванням QR')
    const state = await loadBalance(tx, deps, society)
    applySettlement(tx, deps, society, state, st, deps.now(), actor.uid)
    if (st.responsibleUid) tx.delete(inboxRef(deps, st.responsibleUid, settlementInboxId(id)))
  })
  return { ok: true }
}

/** Кредитор відхиляє запит («гроші не отримано») або боржник відкликає свій. */
async function closePending(deps: Deps, actor: Actor, raw: unknown, who: 'creditor' | 'debtor'): Promise<{ ok: true }> {
  const { sid, id } = parse(settleResolveSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const { society, mine, st } = await loadPending(tx, deps, actor, sid, id)
    if (who === 'creditor' && responsibleUid(society, st.to) !== actor.uid) throw fail('permission-denied', 'Відхилити може лише той, кому повернули')
    if (who === 'debtor' && st.from !== mine.key) throw fail('permission-denied', 'Відкликати може лише автор запиту')
    tx.set(settlementRef(deps, sid, id), { ...st, state: who === 'creditor' ? 'rejected' : 'cancelled', resolvedAt: deps.now() })
    if (st.responsibleUid) tx.delete(inboxRef(deps, st.responsibleUid, settlementInboxId(id)))
  })
  return { ok: true }
}
export const settleReject = (deps: Deps, actor: Actor, raw: unknown) => closePending(deps, actor, raw, 'creditor')
export const settleCancel = (deps: Deps, actor: Actor, raw: unknown) => closePending(deps, actor, raw, 'debtor')

// ---------- Підтвердження: особисте «моє підтвердження не треба» ----------

/**
 * «Моє підтвердження не треба» (на прийом): повернення боргів цій людині враховуються одразу. Налаштування особисте
 * (рішення власника): воно вимикає захист лише власних надходжень, тож інших не зачіпає й згоди решти не потребує. Те, що
 * «вимкнули всі», - наслідок особистих виборів, а не окремий перемикач: новий учасник за замовчуванням підтверджує.
 * Запити, що вже чекали цієї людини, враховуються при вимкненні одразу.
 */
export async function setAutoAcceptance(deps: Deps, actor: Actor, raw: unknown): Promise<{ autoAccept: boolean; applied: number }> {
  const { sid, autoAccept } = parse(acceptSettingSchema, raw)
  let applied = 0
  await deps.db.runTransaction(async (tx) => {
    applied = 0
    const { society, mine } = await loadSociety(tx, deps, sid, actor)
    if ((mine.autoAccept === true) === autoAccept) return
    // Читання (борги, запити до цієї людини) - до записів.
    const [state, waiting] = autoAccept
      ? await Promise.all([
          loadBalance(tx, deps, society),
          tx.get(deps.db.collection(`societies/${sid}/settlements`).where('viewerUids', 'array-contains', actor.uid).where('state', '==', 'pending').limit(100)),
        ])
      : [null, null]
    await saveSociety(tx, deps, society, { ...society, slots: setAutoAccept(society.slots, actor.uid, autoAccept) }, actor.uid)
    if (!state || !waiting) return
    const now = deps.now()
    for (const doc of waiting.docs) {
      const st = doc.data() as SettlementDoc
      if (st.responsibleUid !== actor.uid || st.via === 'qr') continue
      const debt = debtBetween(state.debts, st.from, st.to)
      // Внесок наперед у спільному зборі (більше за борг) підтверджується лише явно: лишається в черзі.
      if (st.fid && st.amount > debt) continue
      if (st.amount <= debt || st.fid) {
        applySettlement(tx, deps, society, state, st, now, actor.uid)
        applied++
      } else tx.set(settlementRef(deps, sid, st.id), { ...st, state: 'rejected', resolvedAt: now })
      tx.delete(inboxRef(deps, actor.uid, settlementInboxId(st.id)))
    }
  })
  return { autoAccept, applied }
}

// ---------- Історія для нового учасника ----------

/**
 * Людина підтвердила участь на позиції, за якою вже є покупки й борги: дописуємо її акаунт тим записам, що за цим ключем
 * (поки вона була лише імʼям, їх бачили лише інші). Ідемпотентно; найкраще - після вступу, не в його транзакції.
 */
export async function grantHistoryAccess(deps: Deps, sid: string, key: string, uid: string): Promise<void> {
  try {
    for (const name of ['purchases', 'debts', 'ledger', 'settlements']) {
      let last: FirebaseFirestore.QueryDocumentSnapshot | undefined
      for (;;) {
        let query = deps.db.collection(`societies/${sid}/${name}`).where('keys', 'array-contains', key).limit(BATCH)
        if (last) query = query.startAfter(last)
        const page = await query.get()
        if (page.empty) break
        const batch = deps.db.batch()
        for (const doc of page.docs) batch.update(doc.ref, { viewerUids: FieldValue.arrayUnion(uid) })
        await batch.commit()
        last = page.docs.at(-1)
        if (page.size < BATCH) break
      }
    }
  } catch (error) {
    logger.error('grantHistoryAccess failed', { sid, key, error: String(error) })
  }
}

/** Прострочені QR-повернення позначаються як `expired` (токен прибирає загальне обслуговування запрошень). */
export async function expireSettlements(deps: Deps, invites: SocietyInviteDoc[]): Promise<void> {
  const settle = invites.filter((invite) => invite.kind === 'settle' && invite.key)
  for (let i = 0; i < settle.length; i += BATCH) {
    const batch = deps.db.batch()
    for (const invite of settle.slice(i, i + BATCH)) {
      batch.set(settlementRef(deps, invite.sid, invite.key as string), { state: 'expired', resolvedAt: deps.now() }, { merge: true })
    }
    await batch.commit()
  }
}

export { MAX_SOCIETY_SLOTS }

/**
 * Повторний взаємозалік без зміни боргів: з часом починаються нові періоди, і обовʼязки перед власниками зборів
 * можуть утворити цикл із боргами. Будь-який учасник може запустити (екран «Баланс» робить це при відкритті).
 */
export async function netSociety(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { sid } = parse(societyIdSchema, raw)
  await rateLimit(deps, actor.uid, 'societyNet', 60, HOUR)
  await deps.db.runTransaction(async (tx) => {
    const { society } = await loadSociety(tx, deps, sid, actor)
    const state = await loadBalance(tx, deps, society)
    changeDebts(tx, deps, society, state, [], deps.now(), actor.uid)
  })
  return { ok: true }
}
