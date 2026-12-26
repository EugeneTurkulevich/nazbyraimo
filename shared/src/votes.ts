import { splitEqual } from './balance'
import { formatUah } from './money'
import type { AudienceItem, SocietySlot, VoteChoice, VoteDoc, VoteVoter } from './types'

/**
 * Голосування + збір (`docs/ARCHITECTURE.md`, розділ 19): чиста логіка статусу, підрахунку, складу й поділу суми.
 * Усе, що рахує гроші, спершу перевіряється тут; сервер лише записує результат.
 */

/** Ключ автора голосування у зборі зі списком: його самого в списку людей збору немає. */
export const ORGANIZER_KEY = 'own'

export type VoteStatus = 'open' | 'closed' | 'cancelled'

/** Закриття за часом обчислюється: щойно `now ≥ closesAt`, голосування закрите (планувальника немає). */
export function voteStatus(vote: Pick<VoteDoc, 'state' | 'closesAt'>, now: number): VoteStatus {
  if (vote.state === 'cancelled') return 'cancelled'
  return now >= vote.closesAt ? 'closed' : 'open'
}

/** Голос позиції: автор завжди «беру участь»; відсутній голос - «не беру участі». */
export function choiceOf(vote: Pick<VoteDoc, 'choices' | 'authorKey'>, key: string): VoteChoice {
  if (key === vote.authorKey) return 'in'
  return vote.choices[key] === 'in' ? 'in' : 'out'
}

export interface VoteTally {
  /** Беруть участь (автор першим). */
  yes: VoteVoter[]
  /** Явно відмовились. */
  no: VoteVoter[]
  /** Не проголосували: рахуються як «не беру участі». */
  silent: VoteVoter[]
}

export function voteTally(vote: Pick<VoteDoc, 'voters' | 'choices' | 'authorKey'>): VoteTally {
  const tally: VoteTally = { yes: [], no: [], silent: [] }
  for (const voter of vote.voters) {
    if (voter.key === vote.authorKey || vote.choices[voter.key] === 'in') tally.yes.push(voter)
    else if (vote.choices[voter.key] === 'out') tally.no.push(voter)
    else tally.silent.push(voter)
  }
  tally.yes.sort((a, b) => Number(b.key === vote.authorKey) - Number(a.key === vote.authorKey))
  return tally
}

export interface VoteFundPlan {
  /** Усі учасники, разом з автором. */
  participants: VoteVoter[]
  /** Хто вносить у збір (без автора). */
  payers: VoteVoter[]
  /** Скільки вносить кожен із них, копійки. */
  each: number
  /** Частка автора з рештою копійок, що не діляться: її він покриває сам. */
  authorShare: number
  /** Цільова сума збору: те, що мають зібрати з інших. */
  target: number
}

export type VoteFundBlock = 'open' | 'cancelled' | 'created' | 'only-author' | 'too-small'

/**
 * Що буде зі збором після закриття голосування: сума ділиться порівну між усіма учасниками, залишок копійок лишається
 * автору (він і так витратив гроші), збір створюється на інших. Якщо інших немає, збір не потрібен - автор залишається
 * єдиним учасником і «сам собі винен» (рішення власника).
 */
export function planVoteFund(vote: VoteDoc, now: number): { ok: true; plan: VoteFundPlan } | { ok: false; reason: VoteFundBlock } {
  const status = voteStatus(vote, now)
  if (status === 'cancelled') return { ok: false, reason: 'cancelled' }
  if (vote.fid) return { ok: false, reason: 'created' }
  if (status === 'open') return { ok: false, reason: 'open' }
  const { yes } = voteTally(vote)
  const payers = yes.filter((voter) => voter.key !== vote.authorKey)
  if (payers.length === 0) return { ok: false, reason: 'only-author' }
  const shares = splitEqual(vote.total, yes.map((voter) => voter.key), vote.authorKey)
  const each = shares ? (shares[payers[0]?.key ?? ''] ?? 0) : 0
  // Усі платники мають отримати однакову додатну частку; решта копійок - автору.
  if (!shares || each < 1 || payers.some((voter) => shares[voter.key] !== each)) return { ok: false, reason: 'too-small' }
  return { ok: true, plan: { participants: yes, payers, each, authorShare: shares[vote.authorKey] ?? 0, target: each * payers.length } }
}

/** Опис збору, створеного за голосуванням: сума, число учасників, частка кожного. */
export function voteFundDescription(vote: Pick<VoteDoc, 'description' | 'total' | 'voters' | 'authorKey'>, plan: VoteFundPlan): string {
  const author = vote.voters.find((voter) => voter.key === vote.authorKey)?.name ?? 'автор'
  const parts = [
    vote.description.trim(),
    `Загальна сума ${formatUah(vote.total)}, учасників ${plan.participants.length}. Кожен вносить по ${formatUah(plan.each)}; частка автора (${author}) - ${formatUah(plan.authorShare)}, її він покриває сам.`,
  ]
  return parts.filter(Boolean).join('\n\n')
}

// ---------- Склад тих, хто голосує ----------

/** Товариство: усі позиції, що не вийшли. Акаунт має лише підтверджена позиція (`member`). */
export function societyVoters(slots: SocietySlot[]): VoteVoter[] {
  return slots
    .filter((slot) => slot.status !== 'left')
    .map((slot) => ({ key: slot.key, name: slot.nick, uid: slot.status === 'member' && slot.uid ? slot.uid : null }))
}

/**
 * Збір зі списком: організатор (автор) і люди зі списку. Акаунт мають ті, хто вже приєднався до збору й привʼязаний до
 * своєї позиції; решту відмічає організатор вручну.
 */
export function fundVoters(items: AudienceItem[], accounts: { uid: string; key: string }[], organizer: { uid: string; name: string }): VoteVoter[] {
  const uidByKey = new Map(accounts.map((account) => [account.key, account.uid]))
  return [
    { key: ORGANIZER_KEY, name: organizer.name, uid: organizer.uid },
    ...items.filter((item) => item.key !== ORGANIZER_KEY).map((item) => ({ key: item.key, name: item.name, uid: uidByKey.get(item.key) ?? null })),
  ]
}

/** Акаунти, що бачать голосування: автор і всі, хто голосує через акаунт. */
export const voteViewers = (voters: VoteVoter[], authorUid: string): string[] => [...new Set([authorUid, ...voters.flatMap((voter) => (voter.uid ? [voter.uid] : []))])]
