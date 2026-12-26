import {
  isId,
  memberAssignSchema,
  memberSchema,
  membershipSchema,
  receiptClaimSchema,
  resolveParticipant,
  type FundraiserDoc,
  type MemberDoc,
  type MembershipDoc,
  type PaymentDoc,
  type ReceiptLinkDoc,
  type SocietyOffer,
} from '@zbyraika/shared'
import { LIMITS } from './config'
import { findSocietyOffer } from './society-core'
import {
  assertId,
  fail,
  fundraiserRef,
  loadOwnedFundraiser,
  parse,
  rateLimit,
  stateRef,
  writeJournal,
  type Actor,
  type Deps,
} from './core'

const HOUR = 3_600_000
const memberRef = (deps: Deps, fid: string, uid: string) => deps.db.doc(`fundraisers/${fid}/members/${uid}`)
const membershipRef = (deps: Deps, uid: string, fid: string) => deps.db.doc(`users/${uid}/memberships/${fid}`)

/**
 * Привʼязує акаунт до збору за кодом чека. Код багаторазовий і діє як спільний ключ,
 * тому невдалі спроби лімітуються (10 на годину на акаунт), а адмін може відкликати доступ.
 * Привʼязка до позиції словника (квартира/відділ) робиться адміном окремо.
 */
export async function claimReceipt(
  deps: Deps,
  actor: Actor,
  raw: unknown,
): Promise<{ fid: string; joined: boolean; fids: string[]; offer: SocietyOffer | null }> {
  const { code } = parse(receiptClaimSchema, raw)
  // Спершу перевіряємо, чи акаунт не заблоковано через забагато невдалих спроб.
  await rateLimit(deps, actor.uid, 'claimFail', LIMITS.claimFailuresPerHour, HOUR, { consume: false })

  const notFound = async () => {
    await rateLimit(deps, actor.uid, 'claimFail', LIMITS.claimFailuresPerHour, HOUR).catch(() => undefined)
    return fail('not-found', 'Код не знайдено')
  }
  if (!isId(code, 'receipt')) throw await notFound()
  const linkSnap = await deps.db.doc(`receiptLinks/${code}`).get()
  if (!linkSnap.exists) throw await notFound()
  const link = linkSnap.data() as ReceiptLinkDoc
  // Чек внеску на кілька зборів відкриває участь в усіх зборах розподілу.
  const targets = link.parts && link.parts.length > 0 ? link.parts : [{ fid: link.fid, pid: link.pid }]

  let joinedFids: string[] = []
  let availableFids: string[] = []
  // Збори на товаристві, платіж яких привʼязано до позиції: можливо, людині варто підтвердити участь у товаристві.
  let hints: { sid: string; key: string }[] = []
  await deps.db.runTransaction(async (tx) => {
    joinedFids = []
    availableFids = []
    hints = []
    const loaded = await Promise.all(
      targets.map(async (target) => {
        const [fSnap, stateSnap, pSnap, mSnap] = await Promise.all([
          tx.get(fundraiserRef(deps.db, target.fid)),
          tx.get(stateRef(deps.db, target.fid)),
          tx.get(deps.db.doc(`fundraisers/${target.fid}/payments/${target.pid}`)),
          tx.get(memberRef(deps, target.fid, actor.uid)),
        ])
        return { fSnap, stateSnap, pSnap, mSnap }
      }),
    )

    // Недоступні збори (заблоковані, відкликаний доступ, скасована частина) пропускаємо;
    // помилка лише якщо нічого не вдалося відкрити.
    let firstError: unknown = null
    const now = deps.now()
    const displayName = actor.displayName ?? 'Учасник'
    for (const { fSnap, stateSnap, pSnap, mSnap } of loaded) {
      if (!fSnap.exists) {
        firstError ??= fail('not-found', 'Код не знайдено')
        continue
      }
      const f = fSnap.data() as FundraiserDoc
      if (f.status === 'blocked' || f.status === 'deleted') {
        firstError ??= fail('failed-precondition', 'Збір недоступний')
        continue
      }
      const blocked = ((stateSnap.data() as { blockedUids?: string[] } | undefined)?.blockedUids ?? []).includes(actor.uid)
      if (blocked) {
        firstError ??= fail('permission-denied', 'Доступ до цього збору відкликано')
        continue
      }
      const payment = pSnap.data() as PaymentDoc | undefined
      if (!payment || payment.state === 'rejected') {
        firstError ??= fail('not-found', 'Код не знайдено')
        continue
      }
      availableFids.push(f.id)
      if (f.societyId && payment.participant) hints.push({ sid: f.societyId, key: payment.participant.key })
      if (mSnap.exists || f.ownerUid === actor.uid) continue

      const member: MemberDoc = {
        uid: actor.uid,
        ownerUid: f.ownerUid,
        displayName,
        participant: null,
        joinedAt: now,
        viaPaymentId: payment.id,
      }
      // Перезаписує й ручну відмітку (`manual`): приєднання за чеком робить її справжньою участю.
      const membership: MembershipDoc = {
        fid: f.id,
        title: f.title,
        coverUrl: f.coverUrl,
        participant: null,
        joinedAt: now,
        source: 'joined',
      }
      tx.set(memberRef(deps, f.id, actor.uid), member)
      tx.set(membershipRef(deps, actor.uid, f.id), membership)
      writeJournal(tx, deps, f, actor.uid, 'member.join', actor.uid, `Новий учасник: ${displayName}`, { paymentId: payment.id })
      joinedFids.push(f.id)
    }
    if (availableFids.length === 0) throw firstError ?? fail('not-found', 'Код не знайдено')
  })
  const offer = await findSocietyOffer(deps, actor, hints)
  return { fid: availableFids[0] as string, joined: joinedFids.length > 0, fids: availableFids, offer }
}

export async function revokeMember(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { fid, uid } = parse(memberSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, fid, actor)
    const [stateSnap, memberSnap] = await Promise.all([tx.get(stateRef(deps.db, fid)), tx.get(memberRef(deps, fid, uid))])
    if ((memberSnap.data() as MemberDoc | undefined)?.viaSociety) {
      throw fail('failed-precondition', 'Цей учасник входить у збір через товариство. Відвʼяжіть збір від товариства або він сам вийде з товариства')
    }
    const blockedUids = (stateSnap.data() as { blockedUids?: string[] } | undefined)?.blockedUids ?? []
    tx.set(stateRef(deps.db, fid), { blockedUids: [...new Set([...blockedUids, uid])] }, { merge: true })
    tx.delete(memberRef(deps, fid, uid))
    tx.delete(membershipRef(deps, uid, fid))
    writeJournal(tx, deps, f, actor.uid, 'member.revoke', uid, 'Доступ учасника відкликано')
  })
  return { ok: true }
}

/** Привʼязує акаунт-учасника до позиції словника (або відвʼязує, якщо позицію не вказано). */
export async function assignMember(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const input = parse(memberAssignSchema, raw)
  await deps.db.runTransaction(async (tx) => {
    const f = await loadOwnedFundraiser(tx, deps, input.fid, actor)
    const snap = await tx.get(memberRef(deps, input.fid, input.uid))
    if (!snap.exists) throw fail('not-found', 'Учасника не знайдено')
    if ((snap.data() as MemberDoc).viaSociety) throw fail('failed-precondition', 'Позицію учасника через товариство веде товариство: це його нік у складі')
    const wantsParticipant = Boolean(input.participantKey) || Boolean(input.participantName)
    const participant = wantsParticipant
      ? resolveParticipant(f.audience, { key: input.participantKey, name: input.participantName })
      : null
    if (wantsParticipant && !participant) throw fail('invalid-argument', 'Невідома позиція зі списку')
    tx.update(memberRef(deps, input.fid, input.uid), { participant })
    tx.update(membershipRef(deps, input.uid, input.fid), { participant })
    writeJournal(
      tx,
      deps,
      f,
      actor.uid,
      'member.assign',
      input.uid,
      participant ? `Учасника привʼязано до «${participant.name}»` : 'Учасника відвʼязано від позиції',
      { participantKey: participant?.key ?? null },
    )
  })
  return { ok: true }
}

/**
 * Ручна відмітка збору в особистому списку «Де я учасник» (рішення власника, раунд 11): для тих, хто лише
 * планує брати участь, лишається анонімним чи ще не приєднався за чеком. Пишеться тільки в `users/{uid}`:
 * власник збору її не бачить (жодного запису в журналі чи списку учасників), доступу до даних для
 * учасників вона не дає. Приєднання за чеком згодом перезаписує її на `joined`.
 */
export async function addMembership(deps: Deps, actor: Actor, raw: unknown): Promise<{ fid: string; source: 'joined' | 'manual' | 'society'; added: boolean }> {
  const { fid } = parse(membershipSchema, raw)
  assertId(fid, 'fundraiser')
  await rateLimit(deps, actor.uid, 'membershipAdd', 60, HOUR)
  const ref = membershipRef(deps, actor.uid, fid)

  let result!: { fid: string; source: 'joined' | 'manual' | 'society'; added: boolean }
  await deps.db.runTransaction(async (tx) => {
    const [fSnap, mSnap, manual] = await Promise.all([
      tx.get(fundraiserRef(deps.db, fid)),
      tx.get(ref),
      tx.get(deps.db.collection(`users/${actor.uid}/memberships`).where('source', '==', 'manual').limit(LIMITS.manualMemberships)),
    ])
    if (!fSnap.exists) throw fail('not-found', 'Збір не знайдено')
    const f = fSnap.data() as FundraiserDoc
    if (f.status === 'blocked' || f.status === 'deleted') throw fail('failed-precondition', 'Збір недоступний')
    if (f.ownerUid === actor.uid) throw fail('failed-precondition', 'Це ваш власний збір: він уже в розділі «Мої збори»')
    if (mSnap.exists) {
      result = { fid, source: (mSnap.data() as MembershipDoc).source ?? 'joined', added: false }
      return
    }
    if (manual.size >= LIMITS.manualMemberships) {
      throw fail('resource-exhausted', `У списку може бути не більше ${LIMITS.manualMemberships} відміток. Приберіть зайві`)
    }
    const membership: MembershipDoc = { fid, title: f.title, coverUrl: f.coverUrl, participant: null, joinedAt: deps.now(), source: 'manual' }
    tx.set(ref, membership)
    result = { fid, source: 'manual', added: true }
  })
  return result
}

/**
 * Прибирає збір зі списку «Де я учасник». Ручна відмітка просто зникає. Для приєднаного учасника це
 * «покинути збір»: зникають запис учасника й доступ до даних для учасників, власник бачить подію в журналі.
 * Блокування немає: повернутись можна, ввівши код із чека знову.
 */
export async function removeMembership(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true; left: boolean }> {
  const { fid } = parse(membershipSchema, raw)
  assertId(fid, 'fundraiser')
  let left = false
  await deps.db.runTransaction(async (tx) => {
    left = false
    const [mSnap, memberSnap, fSnap] = await Promise.all([
      tx.get(membershipRef(deps, actor.uid, fid)),
      tx.get(memberRef(deps, fid, actor.uid)),
      tx.get(fundraiserRef(deps.db, fid)),
    ])
    if (!mSnap.exists) return
    if ((mSnap.data() as MembershipDoc).source === 'society') {
      throw fail('failed-precondition', 'Ви в цьому зборі через товариство. Щоб вийти, вийдіть із товариства')
    }
    const joined = ((mSnap.data() as MembershipDoc).source ?? 'joined') === 'joined'
    tx.delete(membershipRef(deps, actor.uid, fid))
    if (!joined) return
    left = true
    if (memberSnap.exists) tx.delete(memberRef(deps, fid, actor.uid))
    if (fSnap.exists) {
      const f = fSnap.data() as FundraiserDoc
      const name = (memberSnap.data() as MemberDoc | undefined)?.displayName ?? actor.displayName ?? 'Учасник'
      writeJournal(tx, deps, f, actor.uid, 'member.leave', actor.uid, `Учасник покинув збір: ${name}`)
    }
  })
  return { ok: true, left }
}
