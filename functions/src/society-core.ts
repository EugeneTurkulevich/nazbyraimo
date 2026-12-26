import type { DocumentSnapshot, Transaction } from 'firebase-admin/firestore'
import {
  MAX_SOCIETY_FUNDS,
  emptyShared,
  isSharedFund,
  isSharedMode,
  memberUidsOf,
  slotOfUid,
  societyAudience,
  syncRecurringMembers,
  type FundraiserDoc,
  type MemberDoc,
  type MembershipDoc,
  type SocietyDoc,
  type SocietyListItem,
  type SocietyOffer,
  type SocietySlot,
} from '@zbyraika/shared'
import { assertId, fail, fundraiserRef, stateRef, writeFundraiser, writeJournal, type Actor, type Deps } from './core'

export const societyRef = (deps: Deps, sid: string) => deps.db.doc(`societies/${sid}`)
export const listRef = (deps: Deps, uid: string, sid: string) => deps.db.doc(`users/${uid}/societies/${sid}`)
export const inviteRef = (deps: Deps, id: string) => deps.db.doc(`societyInvites/${id}`)
export const inboxRef = (deps: Deps, uid: string, id: string) => deps.db.doc(`users/${uid}/inbox/${id}`)
export const profileRef = (deps: Deps, uid: string) => deps.db.doc(`users/${uid}`)
const memberRef = (deps: Deps, fid: string, uid: string) => deps.db.doc(`fundraisers/${fid}/members/${uid}`)
const membershipRef = (deps: Deps, uid: string, fid: string) => deps.db.doc(`users/${uid}/memberships/${fid}`)

/** Ключ позиції: `u` + 12 випадкових символів (≤ 24, не збігається з ключами `p…` людей і `i<n>` ручних позицій). */
export const newKey = (deps: Deps): string => `u${deps.id('fundraiser').slice(1)}`

export const nickError = (nick?: string) =>
  fail('already-exists', nick ? `Нік «${nick}» у цьому товаристві вже зайнятий` : 'Цей нік у товаристві вже зайнятий')

export interface Loaded {
  society: SocietyDoc
  mine: SocietySlot
}

/** Читання товариства для його учасника. Чужому (і неіснуючому) однаково «не знайдено». */
export async function loadSociety(tx: Transaction, deps: Deps, sid: string, actor: Pick<Actor, 'uid'>): Promise<Loaded> {
  assertId(sid, 'society')
  const snap = await tx.get(societyRef(deps, sid))
  if (!snap.exists) throw fail('not-found', 'Товариство не знайдено')
  const society = snap.data() as SocietyDoc
  const mine = slotOfUid(society.slots, actor.uid)
  if (!mine) throw fail('not-found', 'Товариство не знайдено')
  return { society, mine }
}

const listItemOf = (society: Pick<SocietyDoc, 'id' | 'title'>, slot: SocietySlot): SocietyListItem => ({
  sid: society.id,
  title: society.title,
  key: slot.key,
  nick: slot.nick,
  joinedAt: slot.joinedAt ?? 0,
})

const membersOf = (society: SocietyDoc | null): Map<string, SocietySlot> =>
  new Map((society?.slots ?? []).flatMap((slot) => (slot.status === 'member' && slot.uid ? [[slot.uid, slot] as const] : [])))

// ---------- Збори на товаристві: жива синхронізація (розділ 17.3) ----------

/**
 * Склад збору, призначеного на товариство, береться зі складу товариства. Збір покриття витрат на товаристві стає
 * спільним (розділ 21): отримувача в ньому немає, витрати й передачі грошей ведуться за людьми.
 */
export function withSocietyAudience(f: FundraiserDoc, society: Pick<SocietyDoc, 'id' | 'slots'>, now: number): FundraiserDoc {
  const next: FundraiserDoc = { ...f, societyId: society.id, audience: societyAudience(society.slots, f.audience?.label ?? 'учасник') }
  if (isSharedMode(f.target) && !isSharedFund(f)) next.shared = emptyShared()
  syncRecurringMembers(f, next, now)
  return next
}

const fingerprint = (f: FundraiserDoc) => JSON.stringify([f.societyId ?? null, f.audience, f.recurring ?? null, isSharedFund(f)])

interface Job {
  f: FundraiserDoc
  inPrev: boolean
  inNext: boolean
  /** Учасники-акаунти збору через товариство до і після зміни. */
  before: Map<string, SocietySlot>
  after: Map<string, SocietySlot>
  /** Позиції, для яких треба прочитати документи (додані, вийшли, змінили нік). */
  touched: string[]
  blocked: Set<string>
  reads: Map<string, { member: DocumentSnapshot; membership: DocumentSnapshot }>
}

/**
 * Готує зміни зборів, призначених на товариство, до переходу `prev` → `next` (`next: null` - товариство зникло).
 * Усі читання виконуються тут; повернене замикання лише пише. `known` - збори, яких ще немає в базі (створюються
 * в цій самій транзакції): їх документ уже готовий, лишається записати учасників.
 */
async function planSync(
  tx: Transaction,
  deps: Deps,
  prev: SocietyDoc | null,
  next: SocietyDoc | null,
  actorUid: string,
  known: Map<string, FundraiserDoc>,
): Promise<() => void> {
  const sid = (prev ?? next)?.id ?? ''
  const prevIds = new Set(prev?.attachments.map((a) => a.id) ?? [])
  const nextIds = new Set(next?.attachments.map((a) => a.id) ?? [])
  const ids = [...new Set([...prevIds, ...nextIds])]
  if (ids.length === 0) return () => undefined

  const snaps = await Promise.all(ids.map((id) => (known.has(id) ? Promise.resolve(null) : tx.get(fundraiserRef(deps.db, id)))))
  const prevMembers = membersOf(prev)
  const nextMembers = membersOf(next)
  const jobs: Job[] = []
  ids.forEach((id, index) => {
    const snap = snaps[index]
    const f = known.get(id) ?? (snap?.exists ? (snap.data() as FundraiserDoc) : null)
    if (!f) return
    const inPrev = prevIds.has(id)
    const inNext = nextIds.has(id)
    // Збір у кошику не чіпаємо, поки він там: після відновлення склад звіряється заново.
    if (f.status === 'deleted' && inPrev && inNext) return
    const before = inPrev ? prevMembers : new Map<string, SocietySlot>()
    const after = inNext ? nextMembers : new Map<string, SocietySlot>()
    const touched = new Set<string>()
    for (const [uid, slot] of after) {
      const old = before.get(uid)
      if (!old || old.nick !== slot.nick) touched.add(uid)
    }
    for (const uid of before.keys()) if (!after.has(uid)) touched.add(uid)
    touched.delete(f.ownerUid)
    jobs.push({ f, inPrev, inNext, before, after, touched: [...touched], blocked: new Set(), reads: new Map() })
  })

  await Promise.all(
    jobs.map(async (job) => {
      const addedAny = job.touched.some((uid) => job.after.has(uid) && !job.before.has(uid))
      const [state, ...pairs] = await Promise.all([
        addedAny ? tx.get(stateRef(deps.db, job.f.id)) : Promise.resolve(null),
        ...job.touched.map(async (uid) => {
          const [member, membership] = await Promise.all([tx.get(memberRef(deps, job.f.id, uid)), tx.get(membershipRef(deps, uid, job.f.id))])
          return { uid, member, membership }
        }),
      ])
      job.blocked = new Set((state?.data() as { blockedUids?: string[] } | undefined)?.blockedUids ?? [])
      for (const pair of pairs) job.reads.set(pair.uid, { member: pair.member, membership: pair.membership })
    }),
  )

  return () => {
    const now = deps.now()
    for (const job of jobs) {
      const { f } = job
      let current = f
      if (job.inNext && next) {
        current = withSocietyAudience(f, next, now)
        if (fingerprint(current) !== fingerprint(f) && !known.has(f.id)) {
          const had = new Set(f.audience?.kind === 'list' ? f.audience.items.map((i) => i.key) : [])
          const has = new Set(current.audience?.kind === 'list' ? current.audience.items.map((i) => i.key) : [])
          const added = [...has].filter((k) => !had.has(k)).length
          const removed = [...had].filter((k) => !has.has(k)).length
          const summary = job.inPrev ? `Склад збору оновлено через товариство: +${added}, −${removed}` : `Збір призначено на товариство «${next.title}»`
          writeJournal(tx, deps, f, actorUid, 'fundraiser.society', sid, summary, { added, removed })
          writeFundraiser(tx, deps, current)
        }
      } else if (job.inPrev && !job.inNext) {
        current = { ...f, societyId: null, shared: null }
        writeJournal(tx, deps, f, actorUid, 'fundraiser.society', sid, 'Збір відвʼязано від товариства: список лишився як звичайний', {})
        writeFundraiser(tx, deps, current)
      }

      for (const uid of job.touched) {
        const pair = job.reads.get(uid)
        if (!pair) continue
        const slot = job.after.get(uid)
        const member = pair.member.exists ? (pair.member.data() as MemberDoc) : null
        const mine = member?.viaSociety === sid
        if (slot) {
          const participant = { key: slot.key, name: slot.nick }
          if (!member) {
            if (job.blocked.has(uid)) continue
            const doc: MemberDoc = { uid, ownerUid: f.ownerUid, displayName: slot.nick, participant, joinedAt: now, viaPaymentId: null, viaSociety: sid }
            const mark: MembershipDoc = { fid: f.id, title: current.title, coverUrl: current.coverUrl, participant, joinedAt: now, source: 'society', viaSociety: sid }
            tx.set(memberRef(deps, f.id, uid), doc)
            tx.set(membershipRef(deps, uid, f.id), mark)
          } else if (mine) {
            tx.update(memberRef(deps, f.id, uid), { displayName: slot.nick, participant })
            if (pair.membership.exists) tx.update(membershipRef(deps, uid, f.id), { participant })
          } else if (member.participant === null && !job.before.has(uid)) {
            // Приєднався до збору за кодом із чека ще до товариства: тепер відомо, яка позиція його.
            tx.update(memberRef(deps, f.id, uid), { participant })
            if (pair.membership.exists) tx.update(membershipRef(deps, uid, f.id), { participant })
          }
        } else if (mine) {
          tx.delete(memberRef(deps, f.id, uid))
          const mark = pair.membership.exists ? (pair.membership.data() as MembershipDoc) : null
          if (mark?.source === 'society' && mark.viaSociety === sid) tx.delete(membershipRef(deps, uid, f.id))
        }
      }
    }
  }
}

// ---------- Запис товариства ----------

/**
 * Готує запис товариства `prev` → `next` (`next: null` - товариство зникає): читає все потрібне для зборів на
 * ньому й повертає замикання, що пише товариство, списки його учасників і зміни зборів. Читання - до будь-яких записів.
 */
export async function prepareSave(
  tx: Transaction,
  deps: Deps,
  prev: SocietyDoc | null,
  next: SocietyDoc | null,
  actorUid: string,
  known: Map<string, FundraiserDoc> = new Map(),
): Promise<() => SocietyDoc | null> {
  const writeFunds = await planSync(tx, deps, prev, next, actorUid, known)
  return () => {
    if (!next) {
      if (prev) {
        tx.delete(societyRef(deps, prev.id))
        for (const uid of membersOf(prev).keys()) tx.delete(listRef(deps, uid, prev.id))
      }
      writeFunds()
      return null
    }
    const memberUids = memberUidsOf(next.slots)
    const saved: SocietyDoc = { ...next, memberUids, updatedAt: deps.now() }
    tx.set(societyRef(deps, saved.id), saved)
    const before = membersOf(prev)
    for (const slot of saved.slots) {
      if (slot.status !== 'member' || !slot.uid) continue
      const old = before.get(slot.uid)
      if (!old || old.nick !== slot.nick || prev?.title !== saved.title) tx.set(listRef(deps, slot.uid, saved.id), listItemOf(saved, slot))
    }
    for (const uid of before.keys()) if (!memberUids.includes(uid)) tx.delete(listRef(deps, uid, saved.id))
    writeFunds()
    return saved
  }
}

/** `prepareSave` і одразу запис: для змін, після яких у транзакції не лишається власних читань. */
export async function saveSociety(tx: Transaction, deps: Deps, prev: SocietyDoc | null, next: SocietyDoc | null, actorUid: string): Promise<SocietyDoc | null> {
  return (await prepareSave(tx, deps, prev, next, actorUid))()
}

/**
 * Призначає ще не записаний збір (створюється в цій транзакції) на товариство: перевіряє, що автор - учасник і
 * збір не перевищить ліміт, і повертає готовий до запису збір та замикання запису товариства.
 */
export async function prepareAttachOnCreate(
  tx: Transaction,
  deps: Deps,
  actor: Pick<Actor, 'uid'>,
  sid: string,
  f: FundraiserDoc,
): Promise<{ f: FundraiserDoc; write: () => void }> {
  const { society } = await loadSociety(tx, deps, sid, actor)
  assertCanAttach(society)
  const attached = withSocietyAudience(f, society, deps.now())
  const next: SocietyDoc = { ...society, attachments: [...society.attachments, { kind: 'fundraiser', id: f.id }] }
  const write = await prepareSave(tx, deps, society, next, actor.uid, new Map([[f.id, attached]]))
  return { f: attached, write: () => void write() }
}

export function assertCanAttach(society: SocietyDoc): void {
  if (society.attachments.length >= MAX_SOCIETY_FUNDS) {
    throw fail('failed-precondition', `На одне товариство можна призначити не більше ${MAX_SOCIETY_FUNDS} зборів`)
  }
}

/**
 * Звіряє збір на товаристві з поточним складом (після відновлення з кошика, де синхронізація не велась): готує
 * збір зі свіжим складом і замикання, що додає чи прибирає учасників «через товариство». Збір записує викликач.
 * Якщо товариства вже немає, збір просто стає звичайним.
 */
export async function prepareReconcile(tx: Transaction, deps: Deps, f: FundraiserDoc, actorUid: string): Promise<{ f: FundraiserDoc; write: () => void }> {
  if (!f.societyId) return { f, write: () => undefined }
  const snap = await tx.get(societyRef(deps, f.societyId))
  if (!snap.exists) return { f: { ...f, societyId: null }, write: () => undefined }
  const society = snap.data() as SocietyDoc
  const attachments = [{ kind: 'fundraiser' as const, id: f.id }]
  const existing = await tx.get(deps.db.collection(`fundraisers/${f.id}/members`).where('viaSociety', '==', society.id).limit(500))
  // Те, що вже є у зборі через товариство, подаємо як «попередній склад», решту різниці сервер докладе сам.
  const slots: SocietySlot[] = existing.docs.map((doc) => {
    const member = doc.data() as MemberDoc
    return { key: member.participant?.key ?? member.uid, nick: member.displayName, status: 'member', uid: member.uid, addedBy: null, addedAt: 0, joinedAt: null }
  })
  const synced = withSocietyAudience(f, society, deps.now())
  const write = await planSync(tx, deps, { ...society, slots, attachments }, { ...society, attachments }, actorUid, new Map([[f.id, synced]]))
  return { f: synced, write }
}

/**
 * Чи пропонувати людині, що ввела код чека, підтвердити участь у товаристві (розділ 17.4): платіж привʼязано до
 * позиції-імені збору на товаристві, а вона ще не учасник. Показує лише назву товариства й її нік у складі.
 */
export async function findSocietyOffer(deps: Deps, actor: Pick<Actor, 'uid'>, hints: { sid: string; key: string }[]): Promise<SocietyOffer | null> {
  for (const hint of hints) {
    const snap = await societyRef(deps, hint.sid).get()
    if (!snap.exists) continue
    const society = snap.data() as SocietyDoc
    if (slotOfUid(society.slots, actor.uid)) continue
    const slot = society.slots.find((candidate) => candidate.key === hint.key)
    if (slot?.status === 'named') return { sid: society.id, title: society.title, nick: slot.nick, key: slot.key }
  }
  return null
}
