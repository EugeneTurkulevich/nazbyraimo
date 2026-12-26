import {
  DAY,
  applyExpense,
  expenseInputSchema,
  expenseRejectSchema,
  expenseUpdateSchema,
  formatUah,
  removeRecentExpense,
  upsertRecentExpense,
  type ExpenseDoc,
  type FundraiserDoc,
} from '@zbyraika/shared'
import {
  applyAutoClose,
  assertOpen,
  fail,
  loadOwnedFundraiser,
  parse,
  refreshCollections,
  writeFundraiser,
  writeJournal,
  type Actor,
  type Deps,
} from './core'
import { assertNotShared } from './shared-fund'
import { expenseEntry, syncJarPolling } from './fundraisers'

const expenseRef = (deps: Deps, fid: string, eid: string) => deps.db.doc(`fundraisers/${fid}/expenses/${eid}`)

export async function addExpense(deps: Deps, actor: Actor, raw: unknown): Promise<{ eid: string }> {
  const input = parse(expenseInputSchema, raw)
  const now = deps.now()
  const spentAt = input.spentAt ?? now
  if (spentAt > now + DAY) throw fail('invalid-argument', 'Дата витрати в майбутньому')
  const eid = deps.db.collection(`fundraisers/${input.fid}/expenses`).doc().id

  let written!: FundraiserDoc
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, input.fid, actor)
    assertOpen(f)
    assertNotShared(f, 'витрати додають учасники товариства (з платником і поділом): відкрийте збір і натисніть «Додати витрату»')
    const expense: ExpenseDoc = {
      id: eid,
      ownerUid: f.ownerUid,
      title: input.title,
      description: input.description,
      amount: input.amount,
      links: input.links,
      state: 'confirmed',
      bankItemId: null,
      spentAt,
      createdAt: now,
      updatedAt: now,
    }
    tx.set(expenseRef(deps, f.id, eid), expense)
    writeJournal(tx, deps, f, actor.uid, 'expense.add', eid, `Додано витрату «${expense.title}» ${formatUah(expense.amount)}`, {
      amount: expense.amount,
    })
    written = writeFundraiser(tx, deps, {
      ...f,
      totals: applyExpense(f.totals, expense, 1),
      recentExpenses: upsertRecentExpense(f.recentExpenses, expenseEntry(expense)),
    })
  })
  await refreshCollections(deps, written)
  return { eid }
}

export async function updateExpense(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { fid, eid, patch } = parse(expenseUpdateSchema, raw)
  let written!: FundraiserDoc
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, fid, actor)
    const snap = await tx.get(expenseRef(deps, f.id, eid))
    if (!snap.exists) throw fail('not-found', 'Витрату не знайдено')
    const old = snap.data() as ExpenseDoc
    if (old.state === 'rejected') throw fail('failed-precondition', 'Відхилену витрату не можна змінювати')
    const confirming = patch.confirm === true && old.state === 'unconfirmed'
    const expense: ExpenseDoc = {
      ...old,
      title: patch.title ?? old.title,
      description: patch.description ?? old.description,
      links: patch.links ?? old.links,
      state: confirming ? 'confirmed' : old.state,
      updatedAt: deps.now(),
    }
    tx.set(expenseRef(deps, f.id, eid), expense)
    writeJournal(
      tx,
      deps,
      f,
      actor.uid,
      'expense.update',
      eid,
      confirming ? `Витрату «${expense.title}» підтверджено` : `Витрату «${expense.title}» змінено`,
      { confirm: confirming },
    )
    written = writeFundraiser(tx, deps, {
      ...f,
      pending: confirming ? Math.max(0, (f.pending ?? 0) - 1) : (f.pending ?? 0),
      recentExpenses: upsertRecentExpense(f.recentExpenses, expenseEntry(expense)),
    })
  })
  await refreshCollections(deps, written)
  return { ok: true }
}

export async function rejectExpense(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { fid, eid } = parse(expenseRejectSchema, raw)
  let written!: FundraiserDoc
  let closed = false
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, fid, actor)
    const snap = await tx.get(expenseRef(deps, f.id, eid))
    if (!snap.exists) throw fail('not-found', 'Витрату не знайдено')
    const old = snap.data() as ExpenseDoc
    if (old.state === 'rejected') {
      written = f
      return
    }
    if (old.collectionItem) throw fail('failed-precondition', 'Це частина розподілу банки колекції. Скасуйте розподіл у колекції')
    tx.set(expenseRef(deps, f.id, eid), { ...old, state: 'rejected', updatedAt: deps.now() })
    writeJournal(tx, deps, f, actor.uid, 'expense.reject', eid, `Витрату «${old.title}» ${formatUah(old.amount)} відхилено`, {
      amount: old.amount,
      wasState: old.state,
    })
    const next: FundraiserDoc = {
      ...f,
      totals: applyExpense(f.totals, old, -1),
      pending: old.state === 'unconfirmed' ? Math.max(0, (f.pending ?? 0) - 1) : (f.pending ?? 0),
      recentExpenses: removeRecentExpense(f.recentExpenses, eid),
    }
    // У режимі «мінус витрати» відхилення витрати збільшує прогрес.
    closed = applyAutoClose(tx, deps, next, actor.uid)
    written = writeFundraiser(tx, deps, next)
  })
  if (closed) await syncJarPolling(deps, written)
  await refreshCollections(deps, written)
  return { ok: true }
}
