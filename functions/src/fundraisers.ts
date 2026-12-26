import {
  DAY,
  DEFAULT_TEMPLATE,
  DEFAULT_VISIBILITY,
  emptyTotals,
  fundraiserCreateSchema,
  fundraiserUpdateSchema,
  isSharedMode,
  withSharedState,
  normalizeAudience,
  normalizeVisibility,
  periodIndexAt,
  participantTermsSchema,
  recomputeTotals,
  syncRecurringMembers,
  toPaymentSummary,
  type ExpenseDoc,
  type ExpenseEntry,
  type FundraiserCreateInput,
  type FundraiserDoc,
  type PaymentDoc,
  type Plan,
  type Recurring,
  type RecurringInput,
  type Visibility,
  type PlansInput,
} from '@zbyraika/shared'
import { PAUSED_AT } from './config'
import { prepareAttachOnCreate } from './society-core'
import {
  applyAutoClose,
  fail,
  fundraiserRef,
  loadOwnedFundraiser,
  parse,
  rateLimit,
  refreshCollections,
  writeFundraiser,
  writeJournal,
  type Actor,
  type Deps,
} from './core'

const HOUR = 3_600_000

export function expenseEntry(e: Pick<ExpenseDoc, 'id' | 'title' | 'description' | 'amount' | 'links' | 'spentAt' | 'state'>): ExpenseEntry {
  return {
    id: e.id,
    title: e.title,
    description: e.description,
    amount: e.amount,
    links: e.links,
    at: e.spentAt,
    state: e.state === 'unconfirmed' ? 'unconfirmed' : 'confirmed',
  }
}

/**
 * Призупиняє або відновлює опитування банок збору. Best-effort після коміту:
 * опитувач у будь-якому разі перевіряє статус збору, коли знаходить нові транзакції.
 */
export async function syncJarPolling(deps: Deps, f: Pick<FundraiserDoc, 'id' | 'status' | 'methods'>): Promise<void> {
  const nextPollAt = f.status === 'active' ? deps.now() : PAUSED_AT
  await Promise.all(
    f.methods.jars.map(async (jar) => {
      try {
        await deps.db.doc(`activeJars/${f.id}__${jar.jarId}`).update({ nextPollAt })
      } catch {
        // Документа може не бути (банку щойно видалено) - це нормально.
      }
    }),
  )
}

/** Плани приходять цілим масивом від власника; новим (і дублікатам id) призначаємо власні ідентифікатори. */
function normalizePlans(deps: Deps, plans: PlansInput): Plan[] {
  const seen = new Set<string>()
  return plans.map((plan) => {
    const id = plan.id && !seen.has(plan.id) ? plan.id : deps.db.collection('plans').doc().id
    seen.add(id)
    return { id, description: plan.description, amount: plan.amount, window: plan.window, repeat: plan.repeat, closed: plan.closed }
  })
}

/**
 * Налаштування періодичності від власника. Виняткові умови учасників (`members`) клієнт не задає:
 * їх веде сервер. Минуле не переписується: початок і тип періоду не змінюються, коли вже є внески,
 * а сума за минулі й поточний період лишається, нова діє з наступного.
 */
function applyRecurring(f: FundraiserDoc | null, input: RecurringInput | null, now: number): Recurring | null {
  if (input === null) return null
  const prev = f?.recurring ?? null
  let members: Recurring['members'] = {}
  if (prev && f) {
    const sameSchedule = JSON.stringify(prev.period) === JSON.stringify(input.period) && prev.anchor === input.anchor
    if (!sameSchedule && (f.totals.collected !== 0 || Object.keys(f.totals.byKey).length > 0)) {
      throw fail('failed-precondition', 'Початок і тип періоду не можна змінити, коли вже є внески')
    }
    const current = periodIndexAt(prev, now)
    const frozen = (amounts: Recurring['amounts']) => JSON.stringify(amounts.filter((entry) => entry.from <= current))
    if (current >= 0 && frozen(prev.amounts) !== frozen(input.amounts)) {
      throw fail('failed-precondition', 'Суму за минулі й поточний період змінити не можна: нова сума діє з наступного періоду')
    }
    if (sameSchedule) members = prev.members
  }
  return { period: input.period, anchor: input.anchor, until: input.until, amounts: input.amounts, members }
}

/** Новий збір зі вхідних даних: єдине місце, де складається документ (звичайне створення й збір за голосуванням). */
export function newFundraiserDoc(deps: Deps, ownerUid: string, input: FundraiserCreateInput, fid: string): FundraiserDoc {
  const now = deps.now()
  const startsAt = input.startsAt ?? now
  if (input.deadlineAt !== null && input.deadlineAt <= startsAt) {
    throw fail('invalid-argument', 'Дедлайн має бути пізніше за початок')
  }
  return {
    id: fid,
    ownerUid,
    title: input.title,
    description: input.description,
    coverUrl: input.coverUrl,
    status: 'active',
    startsAt,
    deadlineAt: input.deadlineAt,
    completedAt: null,
    target: input.target,
    audience: normalizeAudience(input.audience),
    methods: { ...input.methods, jars: [] },
    visibility: normalizeVisibility(input.visibility ?? DEFAULT_VISIBILITY),
    plans: normalizePlans(deps, input.plans),
    recurring: applyRecurring(null, input.recurring, now),
    telegram: { enabled: false, chatId: '', template: DEFAULT_TEMPLATE, onBank: true, onManual: true, hasToken: false },
    totals: emptyTotals(),
    pending: 0,
    recentPayments: [],
    recentExpenses: [],
    inCollections: [],
    viewHashes: { public: '', participants: '' },
    createdAt: now,
    updatedAt: now,
  }
}

export async function createFundraiser(deps: Deps, actor: Actor, raw: unknown): Promise<{ fid: string }> {
  const input = parse(fundraiserCreateSchema, raw)
  await rateLimit(deps, actor.uid, 'fundraiserCreate', 30, HOUR)
  const fid = deps.id('fundraiser')
  const f = newFundraiserDoc(deps, actor.uid, input, fid)
  await deps.db.runTransaction(async (tx) => {
    if ((await tx.get(fundraiserRef(deps.db, fid))).exists) throw fail('aborted', 'Спробуйте ще раз')
    // Збір на товариство: склад береться зі складу товариства, учасники отримують доступ автоматично.
    // Читання товариства й учасників - до записів.
    let target = f
    let writeSociety: (() => void) | null = null
    if (input.societyId) {
      const attached = await prepareAttachOnCreate(tx, deps, actor, input.societyId, f)
      target = attached.f
      writeSociety = attached.write
    }
    writeFundraiser(tx, deps, target)
    writeJournal(tx, deps, target, actor.uid, 'fundraiser.create', fid, `Створено збір «${f.title}»`)
    writeSociety?.()
  })
  return { fid }
}

export async function updateFundraiser(deps: Deps, actor: Actor, raw: unknown): Promise<{ status: FundraiserDoc['status'] }> {
  const { fid, patch } = parse(fundraiserUpdateSchema, raw)
  let written!: FundraiserDoc
  let closed = false
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, fid, actor)
    const changed: string[] = []
    const next: FundraiserDoc = { ...f }

    const assign = <K extends 'title' | 'description' | 'coverUrl' | 'startsAt' | 'deadlineAt' | 'target'>(
      key: K,
      value: FundraiserDoc[K] | undefined,
    ) => {
      if (value === undefined || JSON.stringify(value) === JSON.stringify(f[key])) return
      next[key] = value
      changed.push(key)
    }
    assign('title', patch.title)
    assign('description', patch.description)
    assign('coverUrl', patch.coverUrl)
    assign('startsAt', patch.startsAt)
    assign('deadlineAt', patch.deadlineAt)
    // Режим покриття витрат на товаристві робить збір спільним (розділ 21): перемикати його туди й назад не можна.
    if (patch.target && f.societyId && patch.target.mode !== f.target.mode && (isSharedMode(f.target) || isSharedMode(patch.target))) {
      throw fail('failed-precondition', 'Режим покриття витрат на товаристві не можна змінити: створіть новий збір')
    }
    assign('target', patch.target)
    if (patch.audience !== undefined) {
      if (f.societyId) throw fail('failed-precondition', 'Склад цього збору веде товариство. Відвʼяжіть збір від товариства, щоб редагувати список вручну')
      next.audience = normalizeAudience(patch.audience)
      changed.push('audience')
    }
    if (patch.methods !== undefined) {
      next.methods = { ...f.methods, cash: patch.methods.cash, noncash: patch.methods.noncash }
      changed.push('methods')
    }
    if (patch.plans !== undefined) {
      const plans = normalizePlans(deps, patch.plans)
      // Порівнюємо без id, що призначаються заново: якщо нічого не змінилось, не пишемо збір.
      const strip = (list: Plan[]) => JSON.stringify(list.map(({ id: _id, ...rest }) => rest))
      if (strip(plans) !== strip(f.plans ?? [])) {
        next.plans = plans
        changed.push('plans')
      }
    }
    if (patch.recurring !== undefined) {
      const recurring = applyRecurring(f, patch.recurring, deps.now())
      if (JSON.stringify(recurring) !== JSON.stringify(f.recurring ?? null)) {
        next.recurring = recurring
        changed.push('recurring')
      }
    }
    if (patch.visibility !== undefined) {
      const merged: Partial<Visibility> = { ...f.visibility, ...patch.visibility }
      next.visibility = normalizeVisibility(merged)
      changed.push('visibility')
    }
    if (next.deadlineAt !== null && next.deadlineAt <= next.startsAt) {
      throw fail('invalid-argument', 'Дедлайн має бути пізніше за початок')
    }
    if (next.recurring && !next.audience) {
      throw fail('failed-precondition', 'Періодичний збір потребує списку або діапазону учасників')
    }
    if (patch.audience !== undefined) syncRecurringMembers(f, next, deps.now())

    if (changed.length > 0) {
      closed = applyAutoClose(tx, deps, next, actor.uid)
      writeJournal(tx, deps, f, actor.uid, 'fundraiser.update', fid, `Змінено налаштування: ${changed.join(', ')}`, { fields: changed })
      written = writeFundraiser(tx, deps, next)
    } else {
      written = f
    }
  })
  if (closed) await syncJarPolling(deps, written)
  await refreshCollections(deps, written)
  return { status: written.status }
}

/** Власна сума й вихід учасника періодичного збору зі списком (для діапазону винятків немає). */
export async function setParticipantTerms(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { fid, key, amount, until } = parse(participantTermsSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, fid, actor)
    const recurring = f.recurring
    if (!recurring || f.audience?.kind !== 'list') {
      throw fail('failed-precondition', 'Умови учасників задаються лише в періодичному зборі зі списком')
    }
    const item = f.audience.items.find((candidate) => candidate.key === key)
    if (!item) throw fail('not-found', 'Учасника не знайдено')
    const term = { ...(recurring.members[key] ?? {}) }
    if (amount === null) delete term.amount
    else term.amount = amount
    if (until === null) delete term.until
    else {
      const last = periodIndexAt(recurring, until)
      if (last < (term.since ?? 0)) throw fail('invalid-argument', 'Дата виходу раніше за початок участі')
      term.until = last
    }
    const members = { ...recurring.members }
    if (Object.keys(term).length === 0) delete members[key]
    else members[key] = term
    writeJournal(tx, deps, f, actor.uid, 'participant.terms', key, `Умови учасника «${item.name}» змінено`, { key, amount, until })
    writeFundraiser(tx, deps, { ...f, recurring: { ...recurring, members } })
  })
  return { ok: true }
}

export async function setFundraiserStatus(
  deps: Deps,
  actor: Actor,
  raw: { fid: string; status: 'active' | 'completed' },
): Promise<{ status: FundraiserDoc['status'] }> {
  if (raw.status !== 'active' && raw.status !== 'completed') throw fail('invalid-argument', 'Невідомий статус')
  let written!: FundraiserDoc
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, raw.fid, actor)
    if (f.status === raw.status) {
      written = f
      return
    }
    const next: FundraiserDoc = {
      ...f,
      status: raw.status,
      completedAt: raw.status === 'completed' ? deps.now() : null,
    }
    writeJournal(
      tx,
      deps,
      f,
      actor.uid,
      'fundraiser.status',
      f.id,
      raw.status === 'completed' ? 'Збір завершено вручну' : 'Збір відновлено',
    )
    written = writeFundraiser(tx, deps, next)
  })
  await syncJarPolling(deps, written)
  await refreshCollections(deps, written)
  return { status: written.status }
}

/** Ремонт: повний перерахунок підсумків зі збережених платежів і витрат. Рідка операція. */
export async function recomputeFundraiser(deps: Deps, actor: Actor, raw: { fid: string }): Promise<{ collected: number; spent: number }> {
  let written!: FundraiserDoc
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, raw.fid, actor)
    // Підсумки спільного збору виводяться з позицій людей, а не зі збережених платежів і витрат.
    if (f.shared) {
      writeJournal(tx, deps, f, actor.uid, 'fundraiser.recompute', f.id, 'Підсумки перераховано зі стану спільного збору', {})
      written = writeFundraiser(tx, deps, withSharedState(f, f.shared))
      return
    }
    const [paymentSnap, expenseSnap] = await Promise.all([
      tx.get(deps.db.collection(`fundraisers/${f.id}/payments`)),
      tx.get(deps.db.collection(`fundraisers/${f.id}/expenses`)),
    ])
    const payments = paymentSnap.docs.map((d) => d.data() as PaymentDoc)
    const expenses = expenseSnap.docs.map((d) => d.data() as ExpenseDoc)
    const totals = recomputeTotals(payments, expenses)
    const pending = payments.filter((p) => p.state === 'unconfirmed').length + expenses.filter((e) => e.state === 'unconfirmed').length
    const recentPayments = payments
      .filter((p) => p.state !== 'rejected')
      .sort((a, b) => b.paidAt - a.paidAt)
      .slice(0, 20)
      .map(toPaymentSummary)
    const recentExpenses = expenses
      .filter((e) => e.state !== 'rejected')
      .sort((a, b) => b.spentAt - a.spentAt)
      .slice(0, 50)
      .map(expenseEntry)
    writeJournal(tx, deps, f, actor.uid, 'fundraiser.recompute', f.id, 'Підсумки перераховано', {
      collected: totals.collected,
      spent: totals.spent,
    })
    written = writeFundraiser(tx, deps, { ...f, totals, pending, recentPayments, recentExpenses })
  })
  await refreshCollections(deps, written)
  return { collected: written.totals.collected, spent: written.totals.spent }
}

export const ONE_DAY = DAY
