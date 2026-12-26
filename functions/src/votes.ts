import type { Transaction } from 'firebase-admin/firestore'
import {
  MAX_VOTE_VOTERS,
  ORGANIZER_KEY,
  VOTE_MAX_MS,
  VOTE_MIN_MS,
  fundraiserCreateSchema,
  fundVoters,
  isId,
  planVoteFund,
  societyVoters,
  voteCastSchema,
  voteCreateSchema,
  voteFundDescription,
  voteMarkSchema,
  voteRefSchema,
  voteStatus,
  voteViewers,
  type FundraiserDoc,
  type InboxDoc,
  type MemberDoc,
  type MembershipDoc,
  type VoteDoc,
  type VoteFundBlock,
  type VoteVoter,
} from '@zbyraika/shared'
import { fail, fundraiserRef, loadOwnedFundraiser, parse, rateLimit, writeFundraiser, writeJournal, type Actor, type Deps } from './core'
import { newFundraiserDoc } from './fundraisers'
import { inboxRef, loadSociety, profileRef } from './society-core'

const HOUR = 3_600_000
/** Скільки учасників збору читаємо, щоб знайти їхні акаунти (решту автор відмічає вручну). */
const MAX_MEMBERS_READ = 500

/** Господар голосування: товариство (`3…`) або збір зі списком (`0…`); вид - за кодом. */
interface Host {
  kind: VoteDoc['host']['kind']
  id: string
  /** Колекція документа-господаря. */
  collection: 'societies' | 'fundraisers'
}

function hostOf(hostId: string): Host {
  if (isId(hostId, 'society')) return { kind: 'society', id: hostId, collection: 'societies' }
  if (isId(hostId, 'fundraiser')) return { kind: 'fundraiser', id: hostId, collection: 'fundraisers' }
  throw fail('invalid-argument', 'Некоректний код')
}

const voteRef = (deps: Deps, host: Host, vid: string) => deps.db.doc(`${host.collection}/${host.id}/votes/${vid}`)
const inboxId = (vid: string) => `vote-${vid}`

async function loadVote(tx: Transaction, deps: Deps, host: Host, vid: string): Promise<VoteDoc> {
  const snap = await tx.get(voteRef(deps, host, vid))
  if (!snap.exists) throw fail('not-found', 'Голосування не знайдено')
  return snap.data() as VoteDoc
}

/** Голосування бачать і змінюють лише ті, кого воно стосується; сторонньому однаково «не знайдено». */
function assertViewer(vote: VoteDoc, actor: Pick<Actor, 'uid'>): void {
  if (!vote.viewerUids.includes(actor.uid)) throw fail('not-found', 'Голосування не знайдено')
}

function assertAuthor(vote: VoteDoc, actor: Pick<Actor, 'uid'>): void {
  assertViewer(vote, actor)
  if (vote.authorUid !== actor.uid) throw fail('permission-denied', 'Це може зробити лише автор голосування')
}

interface Roster {
  hostTitle: string
  authorKey: string
  authorName: string
  voters: VoteVoter[]
}

/** Склад тих, хто голосує, на момент створення: з товариства чи зі збору зі списком (читання - до записів). */
async function loadRoster(tx: Transaction, deps: Deps, host: Host, actor: Actor): Promise<Roster> {
  if (host.kind === 'society') {
    const { society, mine } = await loadSociety(tx, deps, host.id, actor)
    return { hostTitle: society.title, authorKey: mine.key, authorName: mine.nick, voters: societyVoters(society.slots) }
  }
  const f = await loadOwnedFundraiser(tx, deps, host.id, actor)
  if (f.audience?.kind !== 'list') throw fail('failed-precondition', 'Голосувати можна у зборі зі списком людей')
  const [profile, members] = await Promise.all([
    tx.get(profileRef(deps, actor.uid)),
    tx.get(deps.db.collection(`fundraisers/${f.id}/members`).limit(MAX_MEMBERS_READ)),
  ])
  const nick = (profile.data() as { nick?: unknown } | undefined)?.nick
  const name = typeof nick === 'string' && nick.trim() ? nick.trim() : (actor.displayName ?? 'Організатор')
  const accounts = members.docs.flatMap((doc) => {
    const member = doc.data() as MemberDoc
    return member.participant ? [{ uid: member.uid, key: member.participant.key }] : []
  })
  return { hostTitle: f.title, authorKey: ORGANIZER_KEY, authorName: name, voters: fundVoters(f.audience.items, accounts, { uid: actor.uid, name }) }
}

/** Нове голосування: автор виставляє, що купується, на яку суму й до якого часу триває голосування. */
export async function createVote(deps: Deps, actor: Actor, raw: unknown): Promise<{ vid: string }> {
  const input = parse(voteCreateSchema, raw)
  const host = hostOf(input.hostId)
  await rateLimit(deps, actor.uid, 'voteCreate', 20, HOUR)
  const now = deps.now()
  if (input.closesAt < now + VOTE_MIN_MS) throw fail('invalid-argument', 'Голосування має тривати щонайменше хвилину')
  if (input.closesAt > now + VOTE_MAX_MS) throw fail('invalid-argument', 'Голосування може тривати не довше 60 днів')
  const vid = deps.db.collection(`${host.collection}/${host.id}/votes`).doc().id
  await deps.db.runTransaction(async (tx) => {
    const roster = await loadRoster(tx, deps, host, actor)
    if (roster.voters.length > MAX_VOTE_VOTERS) throw fail('failed-precondition', `Голосувати можуть не більше ${MAX_VOTE_VOTERS} людей`)
    const vote: VoteDoc = {
      id: vid,
      host: { kind: host.kind, id: host.id },
      hostTitle: roster.hostTitle,
      title: input.title,
      description: input.description,
      total: input.total,
      closesAt: input.closesAt,
      authorUid: actor.uid,
      authorKey: roster.authorKey,
      voters: roster.voters,
      choices: { [roster.authorKey]: 'in' },
      marked: [],
      viewerUids: voteViewers(roster.voters, actor.uid),
      state: 'open',
      fid: null,
      createdAt: now,
      updatedAt: now,
    }
    tx.set(voteRef(deps, host, vid), vote)
    // Кожен, хто голосує через акаунт, знайде голосування у своїй скриньці («Де я учасник»).
    for (const voter of roster.voters) {
      if (!voter.uid || voter.uid === actor.uid) continue
      const item: InboxDoc = {
        id: inboxId(vid),
        kind: 'vote.open',
        sid: host.id,
        title: input.title,
        fromNick: roster.authorName,
        voteId: vid,
        amount: input.total,
        closesAt: input.closesAt,
        createdAt: now,
      }
      tx.set(inboxRef(deps, voter.uid, item.id), item)
    }
  })
  return { vid }
}

/** Свій голос: «беру участь» чи «не беру участі»; змінити можна до закриття. Голос автора незмінний. */
export async function castVote(deps: Deps, actor: Actor, raw: unknown): Promise<{ choice: 'in' | 'out' }> {
  const input = parse(voteCastSchema, raw)
  const host = hostOf(input.hostId)
  await rateLimit(deps, actor.uid, 'voteCast', 200, HOUR)
  await deps.db.runTransaction(async (tx) => {
    const vote = await loadVote(tx, deps, host, input.vid)
    assertViewer(vote, actor)
    const now = deps.now()
    const status = voteStatus(vote, now)
    if (status === 'cancelled') throw fail('failed-precondition', 'Голосування скасовано')
    if (status === 'closed') throw fail('failed-precondition', 'Голосування закрито: час минув')
    const voter = vote.voters.find((candidate) => candidate.uid === actor.uid)
    if (!voter) throw fail('failed-precondition', 'Вас немає серед тих, хто голосує')
    if (voter.key === vote.authorKey) throw fail('failed-precondition', 'Автор бере участь автоматично')
    tx.update(voteRef(deps, host, vote.id), { choices: { ...vote.choices, [voter.key]: input.choice }, updatedAt: now })
    tx.delete(inboxRef(deps, actor.uid, inboxId(vote.id)))
  })
  return { choice: input.choice }
}

/** Автор відмічає голос людини без акаунта (вона сама проголосувати не може). До закриття. */
export async function markVote(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const input = parse(voteMarkSchema, raw)
  const host = hostOf(input.hostId)
  await rateLimit(deps, actor.uid, 'voteMark', 300, HOUR)
  await deps.db.runTransaction(async (tx) => {
    const vote = await loadVote(tx, deps, host, input.vid)
    assertAuthor(vote, actor)
    const now = deps.now()
    const status = voteStatus(vote, now)
    if (status === 'cancelled') throw fail('failed-precondition', 'Голосування скасовано')
    if (status === 'closed') throw fail('failed-precondition', 'Голосування закрито: час минув')
    const voter = vote.voters.find((candidate) => candidate.key === input.key)
    if (!voter) throw fail('not-found', 'Такої людини серед голосуючих немає')
    if (voter.uid) throw fail('failed-precondition', 'У цієї людини є акаунт: вона голосує сама')
    tx.update(voteRef(deps, host, vote.id), {
      choices: { ...vote.choices, [voter.key]: input.choice },
      marked: [...new Set([...vote.marked, voter.key])],
      updatedAt: now,
    })
  })
  return { ok: true }
}

/** Автор скасовує голосування (поки збір не створено). Сповіщення учасників зникають. */
export async function cancelVote(deps: Deps, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const input = parse(voteRefSchema, raw)
  const host = hostOf(input.hostId)
  await deps.db.runTransaction(async (tx) => {
    const vote = await loadVote(tx, deps, host, input.vid)
    assertAuthor(vote, actor)
    if (vote.fid) throw fail('failed-precondition', 'Збір уже створено за цим голосуванням')
    if (vote.state === 'cancelled') return
    tx.update(voteRef(deps, host, vote.id), { state: 'cancelled', updatedAt: deps.now() })
    for (const voter of vote.voters) if (voter.uid && voter.uid !== actor.uid) tx.delete(inboxRef(deps, voter.uid, inboxId(vote.id)))
  })
  return { ok: true }
}

const BLOCK_MESSAGE: Record<VoteFundBlock, string> = {
  open: 'Голосування ще триває: збір можна створити, коли воно закриється',
  cancelled: 'Голосування скасовано',
  created: 'Збір за цим голосуванням уже створено',
  'only-author': 'Ніхто, крім вас, не бере участі: збір не потрібен',
  'too-small': 'Сума надто мала, щоб поділити її порівну між усіма учасниками',
}

/**
 * Збір за результатами одним кліком: учасники (крім автора) стають списком збору, сума ділиться порівну, залишок копійок
 * лишається автору. Склад фіксований (не синхронізується з товариством); ті, хто має акаунт, отримують доступ одразу.
 * Повторний виклик не створює другого збору.
 */
export async function createVoteFund(deps: Deps, actor: Actor, raw: unknown): Promise<{ fid: string; created: boolean }> {
  const input = parse(voteRefSchema, raw)
  const host = hostOf(input.hostId)
  await rateLimit(deps, actor.uid, 'fundraiserCreate', 30, HOUR)
  let result!: { fid: string; created: boolean }
  await deps.db.runTransaction(async (tx) => {
    const vote = await loadVote(tx, deps, host, input.vid)
    assertAuthor(vote, actor)
    if (vote.fid) {
      result = { fid: vote.fid, created: false }
      return
    }
    const now = deps.now()
    const planned = planVoteFund(vote, now)
    if (!planned.ok) throw fail('failed-precondition', BLOCK_MESSAGE[planned.reason])
    const { plan } = planned
    const fid = deps.id('fundraiser')
    const create = parse(fundraiserCreateSchema, {
      title: vote.title,
      description: voteFundDescription(vote, plan),
      target: { amount: plan.target, mode: 'fixed', onReach: 'continue' },
      audience: { kind: 'list', label: 'учасник', items: plan.payers.map((voter) => ({ key: voter.key, name: voter.name })) },
    })
    const f: FundraiserDoc = newFundraiserDoc(deps, actor.uid, create, fid)
    if ((await tx.get(fundraiserRef(deps.db, fid))).exists) throw fail('aborted', 'Спробуйте ще раз')

    writeFundraiser(tx, deps, f)
    writeJournal(tx, deps, f, actor.uid, 'fundraiser.create', fid, `Створено збір «${f.title}» за результатами голосування`, { voteId: vote.id, participants: plan.participants.length })
    for (const payer of plan.payers) {
      if (!payer.uid) continue
      const participant = { key: payer.key, name: payer.name }
      const member: MemberDoc = { uid: payer.uid, ownerUid: actor.uid, displayName: payer.name, participant, joinedAt: now, viaPaymentId: null }
      const mark: MembershipDoc = { fid, title: f.title, coverUrl: f.coverUrl, participant, joinedAt: now, source: 'joined' }
      tx.set(deps.db.doc(`fundraisers/${fid}/members/${payer.uid}`), member)
      tx.set(deps.db.doc(`users/${payer.uid}/memberships/${fid}`), mark)
    }
    tx.update(voteRef(deps, host, vote.id), { fid, updatedAt: now })
    result = { fid, created: true }
  })
  return result
}
