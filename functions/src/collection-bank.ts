import type { Transaction } from 'firebase-admin/firestore'
import {
  DAY,
  applyExpense,
  bankAllocateSchema,
  bankItemDismissSchema,
  bankItemUndoSchema,
  collectionJarAddSchema,
  collectionJarRemoveSchema,
  collectionJarShowSchema,
  formatUah,
  removeRecentExpense,
  upsertRecentExpense,
  type CollectionBankItemDoc,
  type CollectionDoc,
  type ExpenseDoc,
  type FundraiserDoc,
  type JarConfig,
} from '@zbyraika/shared'
import { LIMITS } from './config'
import { activeJarId, assertJarFree, fetchJars, monoToHttps, verifyJar, type ActiveJarDoc } from './bank'
import { loadOwnedCollection } from './collections'
import { afterContribution, contributeInTx, rejectContribution, type ContributeResult } from './contributions'
import {
  applyAutoClose,
  assertId,
  assertOpen,
  collectionRef,
  fail,
  fundraiserRef,
  loadOwnedFundraiser,
  parse,
  refreshCollections,
  writeCollection,
  writeFundraiser,
  writeJournal,
  type Actor,
  type Deps,
} from './core'
import { assertNotShared } from './shared-fund'
import { decryptSecret, encryptSecret, tokenFingerprint } from './crypto'
import { expenseEntry, syncJarPolling } from './fundraisers'

const HISTORY_LIMIT_DAYS = 366

const itemRef = (deps: Deps, cid: string, itemId: string) => deps.db.doc(`collections/${cid}/bankItems/${itemId}`)

// ---------- Банки колекції ----------

/**
 * Підключає банку до колекції. Обмеження (рішення власника): банка не може бути підключена вдруге
 * (ні до збору, ні до іншої колекції), а колекція з банкою складається лише зі зборів її власника.
 */
export async function addCollectionJar(deps: Deps, actor: Actor, raw: unknown): Promise<{ jarId: string }> {
  const input = parse(collectionJarAddSchema, raw)
  const jar = await verifyJar(deps, input.token, input.jarId)
  const tokenEnc = encryptSecret(input.token, deps.encKey())
  const tokenId = tokenFingerprint(input.token)
  const now = deps.now()
  const nowSec = Math.floor(now / 1000)

  await deps.db.runTransaction(async (tx) => {
    const c = await loadOwnedCollection(tx, deps, input.cid, actor)
    const snaps = c.fundraiserIds.length > 0 ? await tx.getAll(...c.fundraiserIds.map((id) => fundraiserRef(deps.db, id))) : []
    const foreign = snaps.map((snap) => (snap.exists ? (snap.data() as FundraiserDoc) : null)).find((f) => f && f.ownerUid !== actor.uid)
    if (foreign) {
      throw fail('failed-precondition', `Колекція з банкою може складатися лише з ваших зборів. Приберіть із колекції збір «${foreign.title}»`)
    }
    await assertJarFree(tx, deps, actor, input.jarId, activeJarId(c.id, input.jarId))

    const jars = c.jars ?? []
    const previous = jars.find((j) => j.jarId === input.jarId)
    if (!previous && jars.length >= LIMITS.jarsPerCollection) {
      throw fail('failed-precondition', `Не більше ${LIMITS.jarsPerCollection} банок на колекцію`)
    }
    const since = input.mode === 'withHistory' ? now - HISTORY_LIMIT_DAYS * DAY : now
    const config: JarConfig = {
      jarId: input.jarId,
      title: jar.title,
      pollMinutes: input.pollMinutes,
      since,
      error: null,
      sendId: jar.sendId ?? previous?.sendId ?? null,
      // Повторне підключення (оновлення токена) не змінює вибір власника.
      show: previous?.show ?? 'hidden',
    }
    const active: ActiveJarDoc = {
      fid: '',
      cid: c.id,
      ownerUid: c.ownerUid,
      jarId: input.jarId,
      tokenEnc,
      tokenId,
      pollMinutes: input.pollMinutes,
      nextPollAt: now,
      lastTxSec: nowSec,
      backfill: input.mode === 'withHistory' ? { fromSec: Math.floor(since / 1000), toSec: nowSec } : null,
      failCount: 0,
      errorFlagged: false,
      createdAt: now,
    }
    tx.set(deps.db.doc(`activeJars/${activeJarId(c.id, input.jarId)}`), active)
    writeCollection(tx, deps, { ...c, jars: previous ? jars.map((j) => (j.jarId === input.jarId ? config : j)) : [...jars, config] })
  })
  return { jarId: input.jarId }
}

export async function removeCollectionJar(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { cid, jarId } = parse(collectionJarRemoveSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const c = await loadOwnedCollection(tx, deps, cid, actor)
    const jars = c.jars ?? []
    if (!jars.some((j) => j.jarId === jarId)) throw fail('not-found', 'Банку не підключено')
    tx.delete(deps.db.doc(`activeJars/${activeJarId(c.id, jarId)}`))
    // Уже імпортовані операції лишаються в «нерозібраному»: гроші вже надійшли.
    writeCollection(tx, deps, { ...c, jars: jars.filter((j) => j.jarId !== jarId) })
  })
  return { ok: true }
}

/** Чи показувати посилання на банку колекції на її публічній сторінці. */
export async function setCollectionJarShow(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { cid, jarId, show } = parse(collectionJarShowSchema, raw)

  let fetchedSendId: string | null = null
  if (show !== 'hidden') {
    assertId(cid, 'collection')
    const snap = await collectionRef(deps.db, cid).get()
    const owned = snap.exists ? (snap.data() as CollectionDoc) : null
    // Токен чіпаємо лише для власника колекції.
    if (owned && owned.ownerUid === actor.uid && (owned.jars ?? []).some((j) => j.jarId === jarId && !j.sendId)) {
      const active = await deps.db.doc(`activeJars/${activeJarId(cid, jarId)}`).get()
      if (active.exists) {
        try {
          const token = decryptSecret((active.data() as ActiveJarDoc).tokenEnc, deps.encKey())
          fetchedSendId = (await fetchJars(deps, token)).find((j) => j.id === jarId)?.sendId ?? null
        } catch (error) {
          throw monoToHttps(error)
        }
      }
    }
  }

  await deps.db.runTransaction(async (tx) => {
    const c = await loadOwnedCollection(tx, deps, cid, actor)
    const jars = c.jars ?? []
    const jar = jars.find((j) => j.jarId === jarId)
    if (!jar) throw fail('not-found', 'Банку не підключено')
    const sendId = jar.sendId ?? fetchedSendId
    if (show !== 'hidden' && !sendId) {
      throw fail('failed-precondition', 'monobank не повернув посилання на цю банку. Підключіть банку ще раз.')
    }
    writeCollection(tx, deps, { ...c, jars: jars.map((j) => (j.jarId === jarId ? { ...j, sendId, show } : j)) })
  })
  return { ok: true }
}

// ---------- «Нерозібране» колекції ----------

/** Операції лежать у колекції, власність якої вже перевірено, тож окремої перевірки власника не потрібно. */
async function loadItem(tx: Transaction, deps: Deps, cid: string, itemId: string): Promise<CollectionBankItemDoc> {
  const snap = await tx.get(itemRef(deps, cid, itemId))
  if (!snap.exists) throw fail('not-found', 'Операцію не знайдено')
  return snap.data() as CollectionBankItemDoc
}

/**
 * Розподіляє операцію банки між зборами колекції. Поповнення стає внеском на кілька зборів (джерело
 * «банка», один чек), зняття - витратами збору (сума частин дорівнює сумі операції в обох випадках).
 */
export async function allocateBankItem(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true; contributionId?: string; receiptCode?: string }> {
  const input = parse(bankAllocateSchema, raw)
  for (const part of input.parts) assertId(part.fid, 'fundraiser')

  let contribution: ContributeResult | null = null
  let expenseFunds: FundraiserDoc[] = []
  const closedExpense = new Set<string>()
  const contributionId = deps.db.collection('contributions').doc().id
  const receiptCode = deps.id('receipt')

  await deps.db.runTransaction(async (tx) => {
    contribution = null
    expenseFunds = []
    closedExpense.clear()
    const c = await loadOwnedCollection(tx, deps, input.cid, actor)
    const item = await loadItem(tx, deps, c.id, input.itemId)
    if (item.state === 'allocated') throw fail('failed-precondition', 'Операцію вже розподілено')
    if (item.state === 'dismissed') throw fail('failed-precondition', 'Операцію відхилено. Поверніть її в «нерозібране», щоб розподілити')

    const total = Math.abs(item.amount)
    const sum = input.parts.reduce((acc, part) => acc + part.amount, 0)
    if (sum !== total) {
      throw fail('invalid-argument', `Сума частин ${formatUah(sum)} має дорівнювати сумі операції ${formatUah(total)}`)
    }
    for (const part of input.parts) {
      if (!c.fundraiserIds.includes(part.fid)) throw fail('invalid-argument', 'Збір не входить до колекції')
    }
    const now = deps.now()

    if (item.amount > 0) {
      contribution = await contributeInTx(tx, deps, actor, {
        id: contributionId,
        receiptCode,
        method: 'jar',
        donor: input.donor,
        parts: input.parts,
        note: input.note,
        paidAt: item.time,
        confirmRepeat: input.confirmRepeat,
        source: { type: 'bank', cid: c.id, itemId: item.id },
      })
      tx.set(itemRef(deps, c.id, item.id), {
        ...item,
        state: 'allocated',
        allocation: { kind: 'contribution', contributionId },
        updatedAt: now,
      } satisfies CollectionBankItemDoc)
    } else {
      // Зняття: витрата в кожному збору (спершу всі читання).
      const funds: FundraiserDoc[] = []
      for (const part of input.parts) {
        const f = await loadOwnedFundraiser(tx, deps, part.fid, actor)
        assertOpen(f)
        assertNotShared(f, 'немає спільної банки: гроші переходять між людьми')
        funds.push(f)
      }
      const parts: { fid: string; eid: string; amount: number }[] = []
      funds.forEach((f, i) => {
        const part = input.parts[i]
        if (!part) return
        const eid = deps.db.collection(`fundraisers/${f.id}/expenses`).doc().id
        const expense: ExpenseDoc = {
          id: eid,
          ownerUid: f.ownerUid,
          title: item.description || 'Зняття з банки',
          description: item.comment,
          amount: part.amount,
          links: [],
          state: 'confirmed',
          bankItemId: null,
          collectionItem: { cid: c.id, itemId: item.id },
          spentAt: item.time,
          createdAt: now,
          updatedAt: now,
        }
        tx.set(deps.db.doc(`fundraisers/${f.id}/expenses/${eid}`), expense)
        writeJournal(tx, deps, f, actor.uid, 'expense.add', eid, `Додано витрату «${expense.title}» ${formatUah(expense.amount)} (з банки колекції)`, {
          amount: expense.amount,
          source: 'collection-jar',
          itemId: item.id,
        })
        const written = writeFundraiser(tx, deps, {
          ...f,
          totals: applyExpense(f.totals, expense, 1),
          recentExpenses: upsertRecentExpense(f.recentExpenses, expenseEntry(expense)),
        })
        expenseFunds.push(written)
        parts.push({ fid: f.id, eid, amount: part.amount })
      })
      tx.set(itemRef(deps, c.id, item.id), {
        ...item,
        state: 'allocated',
        allocation: { kind: 'expenses', parts },
        updatedAt: now,
      } satisfies CollectionBankItemDoc)
    }
    tx.update(collectionRef(deps.db, c.id), { pending: Math.max(0, (c.pending ?? 0) - 1) })
  })

  const done = contribution as ContributeResult | null
  if (done) {
    await afterContribution(deps, done)
    return { ok: true, contributionId, receiptCode }
  }
  for (const f of expenseFunds) await refreshCollections(deps, f)
  return { ok: true }
}

/** Операція не наша (чужий переказ): прибирається з «нерозібраного»; можна повернути назад. */
export async function dismissBankItem(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { cid, itemId, dismissed } = parse(bankItemDismissSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const c = await loadOwnedCollection(tx, deps, cid, actor)
    const item = await loadItem(tx, deps, c.id, itemId)
    if (dismissed ? item.state !== 'unallocated' : item.state !== 'dismissed') {
      throw fail('failed-precondition', dismissed ? 'Операцію вже розподілено або відхилено' : 'Операція не відхилена')
    }
    tx.update(itemRef(deps, c.id, itemId), { state: dismissed ? 'dismissed' : 'unallocated', updatedAt: deps.now() })
    tx.update(collectionRef(deps.db, c.id), { pending: Math.max(0, (c.pending ?? 0) + (dismissed ? -1 : 1)) })
  })
  return { ok: true }
}

/** Скасовує розподіл цілком: платежі чи витрати відхиляються, операція знову «нерозібране». */
export async function undoBankAllocation(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { cid, itemId } = parse(bankItemUndoSchema, raw)
  assertId(cid, 'collection')
  const snap = await itemRef(deps, cid, itemId).get()
  if (!snap.exists) throw fail('not-found', 'Операцію не знайдено')
  const first = snap.data() as CollectionBankItemDoc
  if (first.ownerUid !== actor.uid) throw fail('permission-denied', 'Це не ваша операція')
  if (first.state !== 'allocated' || !first.allocation) throw fail('failed-precondition', 'Операція не розподілена')

  // Поповнення: це скасування внеску, яке саме повертає операцію в «нерозібране».
  if (first.allocation.kind === 'contribution') {
    await rejectContribution(deps, actor, { id: first.allocation.contributionId })
    return { ok: true }
  }

  let written: FundraiserDoc[] = []
  const closed = new Set<string>()
  await deps.db.runTransaction(async (tx) => {
    written = []
    closed.clear()
    const c = await loadOwnedCollection(tx, deps, cid, actor)
    const item = await loadItem(tx, deps, cid, itemId)
    if (item.state !== 'allocated' || item.allocation?.kind !== 'expenses') return
    const loaded: { f: FundraiserDoc; expense: ExpenseDoc | null }[] = []
    for (const part of item.allocation.parts) {
      const f = await loadOwnedFundraiser(tx, deps, part.fid, actor)
      const eSnap = await tx.get(deps.db.doc(`fundraisers/${part.fid}/expenses/${part.eid}`))
      loaded.push({ f, expense: eSnap.exists ? (eSnap.data() as ExpenseDoc) : null })
    }
    const now = deps.now()
    for (const { f, expense } of loaded) {
      if (!expense || expense.state === 'rejected') continue
      tx.set(deps.db.doc(`fundraisers/${f.id}/expenses/${expense.id}`), { ...expense, state: 'rejected', updatedAt: now })
      writeJournal(tx, deps, f, actor.uid, 'expense.reject', expense.id, `Витрату «${expense.title}» ${formatUah(expense.amount)} відхилено (розподіл скасовано)`, {
        amount: expense.amount,
        wasState: expense.state,
        itemId,
      })
      const next: FundraiserDoc = {
        ...f,
        totals: applyExpense(f.totals, expense, -1),
        recentExpenses: removeRecentExpense(f.recentExpenses, expense.id),
      }
      // У режимі «мінус витрати» скасування витрати збільшує прогрес.
      if (applyAutoClose(tx, deps, next, actor.uid)) closed.add(f.id)
      written.push(writeFundraiser(tx, deps, next))
    }
    tx.update(itemRef(deps, cid, itemId), { state: 'unallocated', allocation: null, updatedAt: now })
    tx.update(collectionRef(deps.db, cid), { pending: (c.pending ?? 0) + 1 })
  })
  for (const f of written) {
    if (closed.has(f.id)) await syncJarPolling(deps, f)
    await refreshCollections(deps, f)
  }
  return { ok: true }
}
