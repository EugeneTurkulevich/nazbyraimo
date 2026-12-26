import { limit, orderBy, where } from 'firebase/firestore'
import { useState } from 'react'
import { Link } from 'react-router'
import { formatUah, voteStatus, voteTally, type VoteDoc } from '@zbyraika/shared'
import { formatDateTime, formatLeft, plural } from '../../lib/format'
import { useLiveList } from '../../lib/useDoc'
import { useNow } from '../../lib/useNow'
import { Button } from '../../ui/Button'
import { Chip, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { VoteSheet } from './VoteSheet'

/** Колекція голосувань господаря: товариство (`3…`) чи збір (`0…`). */
export const votesPath = (hostId: string): string => `${hostId.startsWith('3') ? 'societies' : 'fundraisers'}/${hostId}/votes`

interface Props {
  hostId: string
  uid: string
  /** Скільки людей голосуватиме. */
  voterCount: number
  hostLabel: string
  /** Підказка над списком. */
  intro?: string
  canCreate?: boolean
}

function VoteRow({ vote, uid, now, hostId }: { vote: VoteDoc; uid: string; now: number; hostId: string }) {
  const status = voteStatus(vote, now)
  const tally = voteTally(vote)
  const mine = vote.voters.find((voter) => voter.uid === uid)
  const answered = mine ? vote.choices[mine.key] !== undefined : true
  return (
    <Link to={`/vote/${hostId}/${vote.id}`} className="list-row" style={{ color: 'inherit', gap: 10 }}>
      <div className="avatar">
        <Icon name="cash" />
      </div>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="truncate" style={{ fontWeight: 650 }}>{vote.title}</div>
        <div className="small muted">
          {formatUah(vote.total)} · беруть участь: {tally.yes.length} з {vote.voters.length}
        </div>
        <div className="small muted">
          {status === 'open' ? `Залишилось ${formatLeft(vote.closesAt - now)}` : status === 'cancelled' ? 'Скасовано' : `Закрито ${formatDateTime(vote.closesAt)}`}
        </div>
      </div>
      {status === 'open' && !answered && <Chip tone="warning">ваш голос</Chip>}
      {status === 'open' && answered && <Chip tone="info">триває</Chip>}
      {status === 'closed' && (vote.fid ? <Chip tone="success" icon="check">збір створено</Chip> : <Chip>закрито</Chip>)}
      {status === 'cancelled' && <Chip>скасовано</Chip>}
      <Icon name="chevron-right" className="faint" />
    </Link>
  )
}

/** Голосування «така-то сума за таке-то» і збір на тих, хто погодився: список і створення нового. */
export function VotesPanel({ hostId, uid, voterCount, hostLabel, intro, canCreate = true }: Props) {
  const now = useNow(15_000)
  const [open, setOpen] = useState(false)
  const votes = useLiveList<VoteDoc>(votesPath(hostId), [where('viewerUids', 'array-contains', uid), orderBy('closesAt', 'desc'), limit(30)], `${hostId}-${uid}`)
  const running = votes.items.filter((vote) => voteStatus(vote, now) === 'open').length

  return (
    <section className="stack" aria-labelledby={`votes-${hostId}`}>
      <div className="row-between">
        <h2 id={`votes-${hostId}`}>Голосування</h2>
        {running > 0 && <Chip tone="info">{running} {plural(running, ['триває', 'тривають', 'тривають'])}</Chip>}
      </div>
      <p className="muted small">
        {intro ?? 'Запропонуйте покупку з сумою: учасники голосують «беру участь» чи ні, а коли час мине, ви одним кліком створюєте збір на тих, хто погодився, із сумою порівну.'}
      </p>
      {canCreate && (
        <Button block onClick={() => setOpen(true)}>
          <Icon name="plus" size={18} /> Нове голосування
        </Button>
      )}
      {votes.loading ? (
        <Skeleton height={72} radius={16} />
      ) : votes.items.length === 0 ? (
        <p className="muted small">Голосувань ще не було.</p>
      ) : (
        <div className="card card-flush list">
          {votes.items.map((vote) => (
            <VoteRow key={vote.id} vote={vote} uid={uid} now={now} hostId={hostId} />
          ))}
        </div>
      )}
      <VoteSheet open={open} onClose={() => setOpen(false)} hostId={hostId} voterCount={voterCount} hostLabel={hostLabel} />
    </section>
  )
}
