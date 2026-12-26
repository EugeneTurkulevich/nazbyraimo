import { createHmac, randomBytes } from 'node:crypto'
import { logger } from 'firebase-functions/logger'
import { HttpsError } from 'firebase-functions/https'
import type { DocumentSnapshot, QueryDocumentSnapshot, Transaction } from 'firebase-admin/firestore'
import {
  MAX_SOCIETIES_PER_USER,
  MAX_SOCIETY_SLOTS,
  isSharedMode,
  SOCIETY_QR_MINUTES,
  isId,
  societyAttachSchema,
  societyDetachSchema,
  addNamedSlots,
  leaveSlot,
  maskEmail,
  memberUidsOf,
  placeMember,
  profileNickSchema,
  renameSlot,
  slotOfUid,
  societyAddNamesSchema,
  societyCreateSchema,
  societyIdSchema,
  societyInboxAcceptSchema,
  societyInboxDeclineSchema,
  societyInviteAccountsSchema,
  societyInviteEmailSchema,
  societyJoinPreviewSchema,
  societyJoinSchema,
  societyNickSchema,
  societyReceiptConfirmSchema,
  societyRenameSchema,
  societySlotSchema,
  type FundraiserDoc,
  type InboxDoc,
  type PaymentDoc,
  type ReceiptLinkDoc,
  type SocietyDoc,
  type SocietyInviteDoc,
  type SocietyListItem,
  type SocietyPreview,
  type SocietySlot,
} from '@zbyraika/shared'
import { LIMITS } from './config'
import { expireSettlements, grantHistoryAccess } from './society-balance'
import { assertId, fail, fundraiserRef, loadOwnedFundraiser, parse, rateLimit, writeFundraiser, type Actor, type Deps } from './core'
import {
  assertCanAttach,
  inboxRef,
  inviteRef,
  loadSociety,
  newKey,
  nickError,
  prepareSave,
  profileRef,
  saveSociety,
  societyRef,
} from './society-core'

const MINUTE = 60_000
const HOUR = 3_600_000
/** Скільки запрошень прибираємо за один прохід при самоліквідації товариства. */
const INVITE_BATCH = 400

/** Токен запрошення: 144 біти, у посиланні й QR. */
const newToken = (): string => randomBytes(18).toString('base64url')

/** Ідентифікатори запрошень акаунту: передбачувані, щоб повторне запрошення нічого не дублювало. */
const accountInviteId = (sid: string, uid: string) => `acc_${sid}_${uid}`
const emailInboxId = (inviteId: string) => `em_${inviteId}`

const defaultNick = (actor: Actor): string => (actor.displayName ?? '').trim().slice(0, 40) || 'Учасник'

/** HMAC-відбиток email: сам email не зберігається, а збіг із підтвердженою поштою акаунта перевіряється порівнянням відбитків. */
function emailHash(deps: Deps, email: string): string {
  return createHmac('sha256', Buffer.from(deps.encKey(), 'base64')).update(email.trim().toLowerCase()).digest('hex')
}

async function profileNick(tx: Transaction, deps: Deps, actor: Actor): Promise<string> {
  const snap = await tx.get(profileRef(deps, actor.uid))
  const nick = (snap.data() as { nick?: unknown } | undefined)?.nick
  return typeof nick === 'string' && nick.trim() ? nick.trim() : defaultNick(actor)
}

/** Запрошення (slot/email) для конкретної позиції товариства. */
const keyedInvites = (deps: Deps, sid: string, key: string) =>
  deps.db.collection('societyInvites').where('sid', '==', sid).where('key', '==', key)

// ---------- Профіль ----------

/** Глобальний нік профілю: підставляється за замовчуванням при створенні й вступі. */
export async function setProfileNick(deps: Deps, actor: Actor, raw: unknown): Promise<{ nick: string }> {
  const { nick } = parse(profileNickSchema, raw)
  await profileRef(deps, actor.uid).set({ nick }, { merge: true })
  return { nick }
}

// ---------- Товариство ----------

export async function createSociety(deps: Deps, actor: Actor, raw: unknown): Promise<{ sid: string; key: string }> {
  const input = parse(societyCreateSchema, raw)
  await rateLimit(deps, actor.uid, 'societyCreate', 20, HOUR)
  const sid = deps.id('society')
  const key = newKey(deps)
  await deps.db.runTransaction(async (tx) => {
    const [mine, nick] = await Promise.all([
      tx.get(deps.db.collection(`users/${actor.uid}/societies`).limit(MAX_SOCIETIES_PER_USER)),
      profileNick(tx, deps, actor),
    ])
    if (mine.size >= MAX_SOCIETIES_PER_USER) {
      throw fail('failed-precondition', `Не більше ${MAX_SOCIETIES_PER_USER} товариств на акаунт`)
    }
    const now = deps.now()
    // Творець завжди учасник: створити товариство, в яке не входиш, неможливо.
    const own: SocietySlot = { key, nick: input.nick ?? nick, status: 'member', uid: actor.uid, addedBy: null, addedAt: now, joinedAt: now }
    const named = addNamedSlots([own], input.names, key, now, () => newKey(deps))
    if (!named.ok) throw named.reason === 'full' ? fail('failed-precondition', `Не більше ${MAX_SOCIETY_SLOTS} позицій у товаристві`) : nickError(named.nick)
    await saveSociety(
      tx,
      deps,
      null,
      {
        id: sid,
        title: input.title,
        memberUids: [],
        slots: named.slots,
        attachments: [],
        createdAt: now,
        updatedAt: now,
      },
      actor.uid,
    )
  })
  return { sid, key }
}

export async function renameSociety(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { sid, title } = parse(societyRenameSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const { society } = await loadSociety(tx, deps, sid, actor)
    if (society.title === title) return
    await saveSociety(tx, deps, society, { ...society, title }, actor.uid)
  })
  return { ok: true }
}

/** Додає позиції-імена. Люди, що ще не підтвердили участь, у складі лише як імена. */
export async function addSocietyNames(deps: Deps, actor: Actor, raw: unknown): Promise<{ keys: string[] }> {
  const { sid, names } = parse(societyAddNamesSchema, raw)
  let keys: string[] = []
  await deps.db.runTransaction(async (tx) => {
    const { society, mine } = await loadSociety(tx, deps, sid, actor)
    const result = addNamedSlots(society.slots, names, mine.key, deps.now(), () => newKey(deps))
    if (!result.ok) throw result.reason === 'full' ? fail('failed-precondition', `Не більше ${MAX_SOCIETY_SLOTS} позицій у товаристві`) : nickError(result.nick)
    keys = result.keys
    await saveSociety(tx, deps, society, { ...society, slots: result.slots }, actor.uid)
  })
  return { keys }
}

/** Прибрати помилкове імʼя: лише позицію без акаунта (підтверджену не може прибрати ніхто). */
export async function removeSocietySlot(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { sid, key } = parse(societySlotSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const { society } = await loadSociety(tx, deps, sid, actor)
    const slot = society.slots.find((s) => s.key === key)
    if (!slot) throw fail('not-found', 'Позицію не знайдено')
    if (slot.status !== 'named') throw fail('failed-precondition', 'Підтверджену участь прибрати не можна')
    const invites = await tx.get(keyedInvites(deps, sid, key))
    await saveSociety(tx, deps, society, { ...society, slots: society.slots.filter((s) => s.key !== key) }, actor.uid)
    for (const doc of invites.docs) tx.delete(doc.ref)
  })
  return { ok: true }
}

/** Власний нік у цьому товаристві (глобальний нік профілю не змінюється). */
export async function setSocietyNick(deps: Deps, actor: Actor, raw: unknown): Promise<{ nick: string }> {
  const { sid, nick } = parse(societyNickSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const { society, mine } = await loadSociety(tx, deps, sid, actor)
    const result = renameSlot(society.slots, mine.key, nick)
    if (!result.ok) throw nickError(nick)
    await saveSociety(tx, deps, society, { ...society, slots: result.slots }, actor.uid)
  })
  return { nick }
}

/**
 * Вихід із товариства. Позиція лишається як `left` (історія, збори, борги); коли виходить остання людина,
 * товариство зникає разом із запрошеннями.
 */
export async function leaveSociety(deps: Deps, actor: Actor, raw: unknown): Promise<{ dissolved: boolean }> {
  const { sid } = parse(societyIdSchema, raw)
  let dissolved = false
  await deps.db.runTransaction(async (tx) => {
    dissolved = false
    const { society } = await loadSociety(tx, deps, sid, actor)
    const slots = leaveSlot(society.slots, actor.uid)
    if (memberUidsOf(slots).length > 0) {
      await saveSociety(tx, deps, society, { ...society, slots }, actor.uid)
      return
    }
    // Останній вийшов: товариство зникає, збори на ньому лишаються звичайними списками з тими самими ключами.
    const write = await prepareSave(tx, deps, society, null, actor.uid)
    const invites = await tx.get(deps.db.collection('societyInvites').where('sid', '==', sid).limit(INVITE_BATCH))
    write()
    for (const doc of invites.docs) tx.delete(doc.ref)
    dissolved = true
  })
  return { dissolved }
}

// ---------- Збори на товаристві ----------

/**
 * Призначає наявний збір на товариство. Робить це лише власник збору, який є учасником товариства. Склад збору
 * відтоді веде товариство. Якщо у збору вже є внески, привʼязані до позицій старого списку, призначити не можна:
 * ключі не збігаються зі складом товариства.
 */
export async function attachFundraiser(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { sid, fid } = parse(societyAttachSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const { society } = await loadSociety(tx, deps, sid, actor)
    const f = await loadOwnedFundraiser(tx, deps, fid, actor)
    if (f.societyId) {
      throw fail('failed-precondition', f.societyId === sid ? 'Збір уже призначено на це товариство' : 'Збір уже призначено на інше товариство. Спершу відвʼяжіть його')
    }
    if (Object.keys(f.totals.byKey).length > 0) {
      throw fail('failed-precondition', 'У збору вже є внески, привʼязані до людей зі списку. Створіть новий збір на товариство')
    }
    // Збір покриття витрат на товаристві стає спільним (розділ 21): внески й витрати в ньому мають платника й отримувача,
    // тож збір із наявними записами без них призначити не можна.
    if (isSharedMode(f.target) && (f.totals.paymentsCount > 0 || f.totals.expensesCount > 0 || f.recurring)) {
      throw fail('failed-precondition', 'У збору покриття витрат уже є внески чи витрати без платника й отримувача. Створіть новий збір на товаристві')
    }
    assertCanAttach(society)
    await saveSociety(tx, deps, society, { ...society, attachments: [...society.attachments, { kind: 'fundraiser', id: fid }] }, actor.uid)
  })
  return { ok: true }
}

/**
 * Відвʼязує збір від товариства (може лише власник збору, навіть вийшовши з товариства). Список лишається
 * звичайним з тими самими ключами; доступ учасникам товариства «через товариство» припиняється.
 */
export async function detachFundraiser(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { fid } = parse(societyDetachSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, fid, actor, { allowBlocked: true, allowDeleted: true })
    if (!f.societyId) return
    if (f.shared && (f.shared.expenses > 0 || f.shared.transfers > 0)) {
      throw fail('failed-precondition', 'У спільному зборі вже є витрати чи передачі грошей, їхні борги лишаються в балансі товариства. Відвʼязати його не можна: завершіть збір')
    }
    const snap = await tx.get(societyRef(deps, f.societyId))
    if (!snap.exists) {
      writeFundraiser(tx, deps, { ...f, societyId: null, shared: null })
      return
    }
    const society = snap.data() as SocietyDoc
    await saveSociety(tx, deps, society, { ...society, attachments: society.attachments.filter((a) => a.id !== fid) }, actor.uid)
  })
  return { ok: true }
}

// ---------- Запрошення: QR і посилання ----------

/** QR-токен учасника. Короткоживучий (10 хвилин), багаторазовий у цей строк; екран оновлює його сам. */
export async function createSocietyQr(deps: Deps, actor: Actor, raw: unknown): Promise<{ token: string; expiresAt: number }> {
  const { sid } = parse(societyIdSchema, raw)
  await rateLimit(deps, actor.uid, 'societyQr', 60, HOUR)
  const token = newToken()
  const expiresAt = deps.now() + SOCIETY_QR_MINUTES * MINUTE
  await deps.db.runTransaction(async (tx) => {
    const { mine } = await loadSociety(tx, deps, sid, actor)
    const invite: SocietyInviteDoc = {
      id: token,
      sid,
      kind: 'qr',
      key: null,
      targetUid: null,
      emailHash: null,
      emailMask: null,
      expiresAt,
      createdByUid: actor.uid,
      createdByKey: mine.key,
      createdAt: deps.now(),
    }
    tx.set(inviteRef(deps, token), invite)
  })
  return { token, expiresAt }
}

/** Посилання-запрошення для конкретної позиції-імені (довготривале, одноразове). Повторний виклик повертає те саме. */
export async function createSlotInvite(deps: Deps, actor: Actor, raw: unknown): Promise<{ token: string }> {
  const { sid, key } = parse(societySlotSchema, raw)
  await rateLimit(deps, actor.uid, 'societyInvite', 60, HOUR)
  const token = newToken()
  let result = token
  await deps.db.runTransaction(async (tx) => {
    result = token
    const { society, mine } = await loadSociety(tx, deps, sid, actor)
    const slot = society.slots.find((s) => s.key === key)
    if (!slot) throw fail('not-found', 'Позицію не знайдено')
    if (slot.status !== 'named') throw fail('failed-precondition', 'Ця людина вже підтвердила участь')
    const existing = await tx.get(keyedInvites(deps, sid, key).where('kind', '==', 'slot').limit(1))
    const found = existing.docs[0]
    if (found) {
      result = found.id
      return
    }
    const invite: SocietyInviteDoc = {
      id: token,
      sid,
      kind: 'slot',
      key,
      targetUid: null,
      emailHash: null,
      emailMask: null,
      expiresAt: null,
      createdByUid: actor.uid,
      createdByKey: mine.key,
      createdAt: deps.now(),
    }
    await saveSociety(tx, deps, society, { ...society, slots: society.slots.map((s) => (s.key === key ? { ...s, invited: true } : s)) }, actor.uid)
    tx.set(inviteRef(deps, token), invite)
  })
  return { token: result }
}

// ---------- Вступ ----------

interface JoinContext {
  society: SocietyDoc
  /** Скільки товариств уже в акаунта (ліміт). */
  count: number
  nick: string
  /** Запрошення на ту саму позицію, що з'їдаються разом із вступом. */
  keyed: QueryDocumentSnapshot[]
  /** Запрошення й сповіщення цього акаунта в це товариство. */
  own: DocumentSnapshot[]
}

/** Читання для вступу (усі читання до записів). */
async function readJoinContext(tx: Transaction, deps: Deps, actor: Actor, sid: string, claimKey: string | null): Promise<JoinContext> {
  const [societySnap, count, nick, keyed, ...own] = await Promise.all([
    tx.get(societyRef(deps, sid)),
    tx.get(deps.db.collection(`users/${actor.uid}/societies`).limit(MAX_SOCIETIES_PER_USER)),
    profileNick(tx, deps, actor),
    claimKey ? tx.get(keyedInvites(deps, sid, claimKey)) : Promise.resolve(null),
    tx.get(inviteRef(deps, accountInviteId(sid, actor.uid))),
    tx.get(inboxRef(deps, actor.uid, accountInviteId(sid, actor.uid))),
  ])
  if (!societySnap.exists) throw fail('not-found', 'Товариство не знайдено')
  return { society: societySnap.data() as SocietyDoc, count: count.size, nick, keyed: keyed?.docs ?? [], own }
}

/** Вступ акаунта: займає позицію (нова, «це я» чи колишня), оновлює списки. Одноразові запрошення спалюються. */
async function applyJoin(
  tx: Transaction,
  deps: Deps,
  actor: Actor,
  ctx: JoinContext,
  input: {
    nick?: string | undefined
    claimKey: string | null
    /** Хто привів людину (ланцюжок запрошень). */
    addedBy: string | null
    /** Одноразове запрошення, що спалюється вступом (QR - багаторазовий, тут null). */
    burnInvite: string | null
  },
): Promise<{ key: string; already: boolean }> {
  const { society } = ctx
  const result = placeMember(society.slots, {
    uid: actor.uid,
    nick: input.nick ?? (input.claimKey ? '' : ctx.nick),
    claimKey: input.claimKey,
    addedBy: input.addedBy,
    now: deps.now(),
    newKey: () => newKey(deps),
  })
  if (!result.ok) {
    if (result.reason === 'nick-taken') throw nickError()
    if (result.reason === 'full') throw fail('failed-precondition', `У товаристві вже ${MAX_SOCIETY_SLOTS} позицій`)
    throw fail('failed-precondition', 'Це імʼя вже підтверджено іншою людиною')
  }
  if (!result.already && ctx.count >= MAX_SOCIETIES_PER_USER) throw fail('failed-precondition', `Не більше ${MAX_SOCIETIES_PER_USER} товариств на акаунт`)
  // Товариство першим (воно читає збори на ньому): записи йдуть після всіх читань.
  if (!result.already) await saveSociety(tx, deps, society, { ...society, slots: result.slots }, actor.uid)
  // Сповіщення й запрошення цього акаунта в це товариство втрачають сенс у будь-якому разі.
  for (const doc of ctx.own) if (doc.exists) tx.delete(doc.ref)
  // Уже учасник: чужі одноразові запрошення не спалюємо.
  if (result.already) return { key: result.key, already: true }
  if (input.burnInvite) tx.delete(inviteRef(deps, input.burnInvite))
  for (const doc of ctx.keyed) tx.delete(doc.ref)
  return { key: result.key, already: false }
}

/** Читає запрошення за токеном; недійсне чи прострочене - «не знайдено» без деталей. */
async function readInvite(tx: Transaction, deps: Deps, token: string): Promise<SocietyInviteDoc> {
  const snap = await tx.get(inviteRef(deps, token))
  if (!snap.exists) throw fail('not-found', 'Запрошення недійсне або застаріле')
  const invite = snap.data() as SocietyInviteDoc
  if (invite.expiresAt !== null && invite.expiresAt <= deps.now()) throw fail('not-found', 'Запрошення недійсне або застаріле')
  return invite
}

const failedToken = async (deps: Deps, actor: Actor) => {
  await rateLimit(deps, actor.uid, 'societyJoinFail', 10, HOUR).catch(() => undefined)
}

/** Що побачить людина, відкривши запрошення: назву, хто запросив, імена для «це я». Складу не розкриваємо. */
export async function previewSocietyJoin(deps: Deps, actor: Actor, raw: unknown): Promise<SocietyPreview> {
  const { token } = parse(societyJoinPreviewSchema, raw)
  await rateLimit(deps, actor.uid, 'societyJoinFail', 10, HOUR, { consume: false })
  const inviteSnap = await inviteRef(deps, token).get()
  const invite = inviteSnap.exists ? (inviteSnap.data() as SocietyInviteDoc) : null
  const expired = !invite || invite.kind === 'settle' || (invite.expiresAt !== null && invite.expiresAt <= deps.now())
  const [societySnap, profile] = invite && !expired
    ? await Promise.all([societyRef(deps, invite.sid).get(), profileRef(deps, actor.uid).get()])
    : [null, null]
  if (!invite || expired || !societySnap?.exists) {
    await failedToken(deps, actor)
    throw fail('not-found', 'Запрошення недійсне або застаріле')
  }
  const society = societySnap.data() as SocietyDoc
  const nick = (profile?.data() as { nick?: unknown } | undefined)?.nick
  const author = society.slots.find((s) => s.key === invite.createdByKey)
  const mine = slotOfUid(society.slots, actor.uid)
  const slot = invite.key ? society.slots.find((s) => s.key === invite.key && s.status === 'named') : undefined
  return {
    kind: invite.kind,
    title: society.title,
    fromNick: author?.nick ?? '',
    sid: mine ? society.id : null,
    suggestedNick: typeof nick === 'string' && nick.trim() ? nick.trim() : defaultNick(actor),
    slot: slot ? { key: slot.key, nick: slot.nick } : null,
    pending: mine || invite.key ? [] : society.slots.filter((s) => s.status === 'named').map((s) => ({ key: s.key, nick: s.nick })),
  }
}

/** Підтвердження участі за токеном (QR чи посилання на позицію): людина сама вибирає нік. */
export async function joinSociety(deps: Deps, actor: Actor, raw: unknown): Promise<{ sid: string; key: string; already: boolean }> {
  const input = parse(societyJoinSchema, raw)
  await rateLimit(deps, actor.uid, 'societyJoinFail', 10, HOUR, { consume: false })
  await rateLimit(deps, actor.uid, 'societyJoin', 30, HOUR)
  try {
    const result = await deps.db.runTransaction(async (tx) => {
      const invite = await readInvite(tx, deps, input.token)
      // Токен повернення боргу - не запрошення: він лише для кредитора й лише для підтвердження.
      if (invite.kind === 'settle') throw fail('not-found', 'Запрошення недійсне або застаріле')
      if (invite.kind === 'account' || invite.kind === 'email') {
        throw fail('permission-denied', 'Це запрошення відкривається зі списку «Де я учасник»')
      }
      // Для посилання на позицію «це я» зафіксовано запрошенням; для QR - вибором людини.
      const claimKey = invite.kind === 'slot' ? invite.key : (input.claimKey ?? null)
      const ctx = await readJoinContext(tx, deps, actor, invite.sid, claimKey)
      const joined = await applyJoin(tx, deps, actor, ctx, {
        nick: input.nick,
        claimKey,
        addedBy: invite.createdByKey,
        burnInvite: invite.kind === 'qr' ? null : invite.id,
      })
      return { sid: invite.sid, ...joined }
    })
    // Покупки й борги за цією позицією, що були до підтвердження, тепер видно й цьому акаунту.
    if (!result.already) await grantHistoryAccess(deps, result.sid, result.key, actor.uid)
    return result
  } catch (error) {
    if (error instanceof HttpsError && error.code === 'not-found') await failedToken(deps, actor)
    throw error
  }
}

/**
 * Підтвердження участі за кодом чека (розділ 17.4): платіж привʼязано до позиції-імені збору на товаристві, людина
 * знає код (отже вносила гроші) й вирішує, що ця позиція - її. Перший, хто підтвердив, займає позицію.
 */
export async function confirmByReceipt(deps: Deps, actor: Actor, raw: unknown): Promise<{ sid: string; key: string }> {
  const input = parse(societyReceiptConfirmSchema, raw)
  await rateLimit(deps, actor.uid, 'claimFail', LIMITS.claimFailuresPerHour, HOUR, { consume: false })
  await rateLimit(deps, actor.uid, 'societyJoin', 30, HOUR)
  const refuse = async (message: string) => {
    await rateLimit(deps, actor.uid, 'claimFail', LIMITS.claimFailuresPerHour, HOUR).catch(() => undefined)
    return fail('not-found', message)
  }
  if (!isId(input.code, 'receipt')) throw await refuse('Код не знайдено')
  const result = await deps.db.runTransaction(async (tx) => {
    const linkSnap = await tx.get(deps.db.doc(`receiptLinks/${input.code}`))
    if (!linkSnap.exists) throw await refuse('Код не знайдено')
    const link = linkSnap.data() as ReceiptLinkDoc
    const targets = link.parts && link.parts.length > 0 ? link.parts : [{ fid: link.fid, pid: link.pid }]
    const loaded = await Promise.all(
      targets.map(async (target) => {
        const [fSnap, pSnap] = await Promise.all([tx.get(fundraiserRef(deps.db, target.fid)), tx.get(deps.db.doc(`fundraisers/${target.fid}/payments/${target.pid}`))])
        const f = fSnap.exists ? (fSnap.data() as FundraiserDoc) : null
        const payment = pSnap.exists ? (pSnap.data() as PaymentDoc) : null
        if (!f?.societyId || f.status === 'blocked' || f.status === 'deleted' || !payment || payment.state === 'rejected' || !payment.participant) return null
        return { sid: f.societyId, key: payment.participant.key }
      }),
    )
    const hints = loaded.filter((hint): hint is { sid: string; key: string } => hint !== null)
    const societies = await Promise.all(hints.map((hint) => tx.get(societyRef(deps, hint.sid))))
    const index = societies.findIndex((snap, i) => {
      if (!snap.exists) return false
      const society = snap.data() as SocietyDoc
      return society.slots.find((slot) => slot.key === hints[i]?.key)?.status === 'named'
    })
    const hint = hints[index]
    if (!hint) throw await refuse('Для цього коду немає пропозиції вступити до товариства')
    const ctx = await readJoinContext(tx, deps, actor, hint.sid, hint.key)
    if (slotOfUid(ctx.society.slots, actor.uid)) throw fail('failed-precondition', 'Ви вже учасник цього товариства')
    const slot = ctx.society.slots.find((candidate) => candidate.key === hint.key)
    const joined = await applyJoin(tx, deps, actor, ctx, { nick: input.nick, claimKey: hint.key, addedBy: slot?.addedBy ?? null, burnInvite: null })
    return { sid: hint.sid, key: joined.key }
  })
  await grantHistoryAccess(deps, result.sid, result.key, actor.uid)
  return result
}

// ---------- Запрошення для наявних акаунтів і за email ----------

/**
 * Запросити наявних користувачів: тих, хто приєднався до моїх зборів, чи учасників моїх інших товариств.
 * Запрошення одразу лягає у вхідний ящик адресата; людина підтверджує сама.
 */
export async function inviteAccounts(deps: Deps, actor: Actor, raw: unknown): Promise<{ invited: number }> {
  const { sid, targets } = parse(societyInviteAccountsSchema, raw)
  await rateLimit(deps, actor.uid, 'societyInvite', 60, HOUR)
  let invited = 0
  await deps.db.runTransaction(async (tx) => {
    invited = 0
    const { society, mine } = await loadSociety(tx, deps, sid, actor)
    // Адресати: перевіряємо на сервері, що запрошувач справді має до них доступ.
    const fundraisers = new Map<string, Promise<DocumentSnapshot>>()
    const societies = new Map<string, Promise<DocumentSnapshot>>()
    const resolved = await Promise.all(
      targets.map(async (target): Promise<string | null> => {
        if (target.from === 'fundraiser') {
          assertId(target.fid, 'fundraiser')
          if (!fundraisers.has(target.fid)) fundraisers.set(target.fid, tx.get(deps.db.doc(`fundraisers/${target.fid}`)))
          const [f, m] = await Promise.all([fundraisers.get(target.fid)!, tx.get(deps.db.doc(`fundraisers/${target.fid}/members/${target.uid}`))])
          if (!f.exists || (f.data() as FundraiserDoc).ownerUid !== actor.uid || !m.exists) return null
          return target.uid
        }
        assertId(target.sid, 'society')
        if (!societies.has(target.sid)) societies.set(target.sid, tx.get(societyRef(deps, target.sid)))
        const other = await societies.get(target.sid)!
        if (!other.exists) return null
        const doc = other.data() as SocietyDoc
        if (!slotOfUid(doc.slots, actor.uid)) return null
        return doc.slots.find((s) => s.key === target.key && s.status === 'member')?.uid ?? null
      }),
    )
    const uids = [...new Set(resolved.filter((uid): uid is string => uid !== null && uid !== actor.uid && !society.memberUids.includes(uid)))]
    const existing = await Promise.all(uids.map((uid) => tx.get(inviteRef(deps, accountInviteId(sid, uid)))))
    const now = deps.now()
    uids.forEach((uid, index) => {
      if (existing[index]?.exists) return
      const id = accountInviteId(sid, uid)
      const invite: SocietyInviteDoc = {
        id,
        sid,
        kind: 'account',
        key: null,
        targetUid: uid,
        emailHash: null,
        emailMask: null,
        expiresAt: null,
        createdByUid: actor.uid,
        createdByKey: mine.key,
        createdAt: now,
      }
      const item: InboxDoc = { id, kind: 'society.invite', sid, title: society.title, fromNick: mine.nick, inviteId: id, createdAt: now }
      tx.set(inviteRef(deps, id), invite)
      tx.set(inboxRef(deps, uid, id), item)
      invited++
    })
  })
  return { invited }
}

/**
 * Запросити за email: у складі зʼявляється імʼя з позначкою «запрошено» і маскою пошти. Сам email не зберігається, лише
 * відбиток. Людина побачить запрошення, коли увійде з підтвердженим цим самим email. Листи не надсилаються.
 */
export async function inviteByEmail(deps: Deps, actor: Actor, raw: unknown): Promise<{ key: string | null }> {
  const { sid, email, nick } = parse(societyInviteEmailSchema, raw)
  await rateLimit(deps, actor.uid, 'societyInviteEmail', 30, HOUR)
  const hash = emailHash(deps, email)
  // Чи є вже акаунт із такою підтвердженою поштою: тоді запрошення одразу лягає йому у вхідний ящик.
  const account = await deps.auth.getUserByEmail(email).catch(() => null)
  const targetUid = account?.emailVerified ? account.uid : null
  let key: string | null = null
  await deps.db.runTransaction(async (tx) => {
    key = null
    const { society, mine } = await loadSociety(tx, deps, sid, actor)
    // Така людина вже в товаристві: нічого не робимо (відповідь однакова, щоб не розкривати зв'язок email-акаунт).
    if (targetUid && society.memberUids.includes(targetUid)) return
    const named = addNamedSlots(society.slots, [nick], mine.key, deps.now(), () => newKey(deps))
    if (!named.ok) throw named.reason === 'full' ? fail('failed-precondition', `Не більше ${MAX_SOCIETY_SLOTS} позицій у товаристві`) : nickError(named.nick)
    const slotKey = named.keys[0]!
    const mask = maskEmail(email)
    const slots = named.slots.map((s) => (s.key === slotKey ? { ...s, invited: true, emailMask: mask } : s))
    await saveSociety(tx, deps, society, { ...society, slots }, actor.uid)
    const token = newToken()
    const now = deps.now()
    const invite: SocietyInviteDoc = {
      id: token,
      sid,
      kind: 'email',
      key: slotKey,
      targetUid: null,
      emailHash: hash,
      emailMask: mask,
      expiresAt: null,
      createdByUid: actor.uid,
      createdByKey: mine.key,
      createdAt: now,
    }
    tx.set(inviteRef(deps, token), invite)
    if (targetUid) {
      const item: InboxDoc = { id: emailInboxId(token), kind: 'society.invite', sid, title: society.title, fromNick: mine.nick, inviteId: token, createdAt: now }
      tx.set(inboxRef(deps, targetUid, item.id), item)
    }
    key = slotKey
  })
  return { key }
}

/**
 * Після входу з підтвердженим email: запрошення, видані на цю пошту, лягають у вхідний ящик.
 * Ідемпотентно; викликається один раз за сесію.
 */
export async function syncEmailInvites(deps: Deps, actor: Actor): Promise<{ added: number }> {
  if (!actor.email || !actor.emailVerified) return { added: 0 }
  await rateLimit(deps, actor.uid, 'societySync', 30, HOUR)
  const hash = emailHash(deps, actor.email)
  let added = 0
  await deps.db.runTransaction(async (tx) => {
    added = 0
    const found = await tx.get(deps.db.collection('societyInvites').where('emailHash', '==', hash).limit(20))
    const invites = found.docs.map((doc) => doc.data() as SocietyInviteDoc).filter((invite) => invite.kind === 'email')
    const reads = await Promise.all(
      invites.map((invite) => Promise.all([tx.get(societyRef(deps, invite.sid)), tx.get(inboxRef(deps, actor.uid, emailInboxId(invite.id)))])),
    )
    invites.forEach((invite, index) => {
      const [societySnap, inboxSnap] = reads[index]!
      if (!societySnap.exists || inboxSnap.exists) return
      const society = societySnap.data() as SocietyDoc
      if (society.memberUids.includes(actor.uid)) return
      const from = society.slots.find((s) => s.key === invite.createdByKey)
      const item: InboxDoc = {
        id: emailInboxId(invite.id),
        kind: 'society.invite',
        sid: society.id,
        title: society.title,
        fromNick: from?.nick ?? '',
        inviteId: invite.id,
        createdAt: deps.now(),
      }
      tx.set(inboxRef(deps, actor.uid, item.id), item)
      added++
    })
  })
  return { added }
}

/** Чи запрошення адресоване саме цьому акаунту. */
function addressedTo(deps: Deps, actor: Actor, invite: SocietyInviteDoc): boolean {
  if (invite.kind === 'account') return invite.targetUid === actor.uid
  if (invite.kind === 'email') {
    return !!actor.email && actor.emailVerified === true && invite.emailHash === emailHash(deps, actor.email)
  }
  return false
}

/** Прийняти запрошення зі вхідного ящика (акаунт чи email): людина вибирає нік і підтверджує участь. */
export async function acceptInbox(deps: Deps, actor: Actor, raw: unknown): Promise<{ sid: string; key: string }> {
  const input = parse(societyInboxAcceptSchema, raw)
  await rateLimit(deps, actor.uid, 'societyJoin', 30, HOUR)
  const result = await deps.db.runTransaction(async (tx) => {
    const itemRef = inboxRef(deps, actor.uid, input.id)
    const itemSnap = await tx.get(itemRef)
    if (!itemSnap.exists) throw fail('not-found', 'Запрошення не знайдено')
    const item = itemSnap.data() as InboxDoc
    if (item.kind !== 'society.invite' || !item.inviteId) throw fail('failed-precondition', 'Це сповіщення не запрошення')
    const inviteSnap = await tx.get(inviteRef(deps, item.inviteId))
    if (!inviteSnap.exists) {
      tx.delete(itemRef)
      throw fail('not-found', 'Запрошення більше недійсне')
    }
    const invite = inviteSnap.data() as SocietyInviteDoc
    if (!addressedTo(deps, actor, invite)) throw fail('permission-denied', 'Це запрошення адресоване не вам')
    const ctx = await readJoinContext(tx, deps, actor, invite.sid, invite.key)
    const joined = await applyJoin(tx, deps, actor, ctx, { nick: input.nick, claimKey: invite.key, addedBy: invite.createdByKey, burnInvite: invite.id })
    tx.delete(itemRef)
    return { sid: invite.sid, key: joined.key }
  })
  await grantHistoryAccess(deps, result.sid, result.key, actor.uid)
  return result
}

/** Відхилити запрошення: прибирає його зі скриньки й саме запрошення, а позицію-імʼя лишає без позначки. */
export async function declineInbox(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { id } = parse(societyInboxDeclineSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const itemRef = inboxRef(deps, actor.uid, id)
    const itemSnap = await tx.get(itemRef)
    if (!itemSnap.exists) return
    const item = itemSnap.data() as InboxDoc
    // Запити повернення й вимкнення підтверджень «відхиляються» на сторінці товариства; тут їх лише прибирають зі скриньки.
    if (item.kind !== 'society.invite' || !item.inviteId) {
      tx.delete(itemRef)
      return
    }
    const inviteSnap = await tx.get(inviteRef(deps, item.inviteId))
    const societySnap = inviteSnap.exists ? await tx.get(societyRef(deps, item.sid)) : null
    const invite = inviteSnap.exists ? (inviteSnap.data() as SocietyInviteDoc) : null
    const mine = invite !== null && addressedTo(deps, actor, invite)
    if (mine && invite.kind === 'email' && invite.key && societySnap?.exists) {
      const society = societySnap.data() as SocietyDoc
      const slots = society.slots.map((s) => {
        if (s.key !== invite.key) return s
        const clean: SocietySlot = { ...s }
        delete clean.invited
        delete clean.emailMask
        return clean
      })
      await saveSociety(tx, deps, society, { ...society, slots }, actor.uid)
    }
    tx.delete(itemRef)
    if (mine) tx.delete(inviteRef(deps, invite.id))
  })
  return { ok: true }
}

// ---------- Обслуговування ----------

/** Прибирає прострочені QR-запрошення (щоденне обслуговування). */
export async function purgeExpiredInvites(deps: Deps): Promise<number> {
  const now = deps.now()
  let purged = 0
  for (;;) {
    const batch = await deps.db.collection('societyInvites').where('expiresAt', '<', now).limit(INVITE_BATCH).get()
    if (batch.empty) break
    await expireSettlements(deps, batch.docs.map((doc) => doc.data() as SocietyInviteDoc))
    const writer = deps.db.batch()
    for (const doc of batch.docs) writer.delete(doc.ref)
    await writer.commit()
    purged += batch.size
    if (batch.size < INVITE_BATCH) break
  }
  if (purged > 0) logger.info('purgeExpiredInvites', { purged })
  return purged
}
