import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { formatUah, planVoteFund, voteStatus, voteTally, type VoteChoice, type VoteDoc, type VoteVoter } from '@zbyraika/shared'
import { api } from '../../api'
import { formatDateTime, formatLeft, initials, plural } from '../../lib/format'
import { useLiveDoc } from '../../lib/useDoc'
import { useDocumentTitle, useNow } from '../../lib/useNow'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { Banner, Chip, Empty, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { Page, TopBar } from '../../ui/Layout'
import { votesPath } from './VotesPanel'

interface RowProps {
  voter: VoteVoter
  vote: VoteDoc
  myUid: string
  silent: boolean
  /** Автор може відмітити голос людини без акаунта. */
  canMark: boolean
  busy: boolean
  onMark: (choice: VoteChoice) => void
}

function VoterRow({ voter, vote, myUid, silent, canMark, busy, onMark }: RowProps) {
  const choice = vote.choices[voter.key]
  return (
    <div className="list-row" style={{ gap: 10, flexWrap: 'wrap' }}>
      <div className="avatar">{initials(voter.name)}</div>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="truncate" style={{ fontWeight: 650 }}>{voter.name}</div>
        <div className="small muted">
          {voter.key === vote.authorKey
            ? 'Автор: бере участь автоматично'
            : vote.marked.includes(voter.key)
              ? 'Відмітив автор'
              : voter.uid === null
                ? 'Без акаунта: голос відмічає автор'
                : silent
                  ? 'Ще не відповів(ла)'
                  : ''}
        </div>
      </div>
      {voter.uid === myUid && <Chip tone="info">це ви</Chip>}
      {canMark && (
        <div className="row" style={{ gap: 6 }}>
          <Button size="sm" variant={choice === 'in' ? 'primary' : 'secondary'} disabled={busy} aria-label={`${voter.name}: бере участь`} onClick={() => onMark('in')}>
            <Icon name="check" size={16} />
          </Button>
          <Button size="sm" variant={choice === 'out' ? 'primary' : 'secondary'} disabled={busy} aria-label={`${voter.name}: не бере участі`} onClick={() => onMark('out')}>
            <Icon name="close" size={16} />
          </Button>
        </div>
      )}
    </div>
  )
}

/**
 * Сторінка голосування `/vote/<господар>/<код>`: пропозиція, відкриті голоси, зворотний відлік, свій голос і - для
 * автора - відмітки за людей без акаунта, скасування та створення збору одним кліком після закриття.
 */
export function VotePage() {
  const { hostId = '', vid = '' } = useParams()
  const { user, ready } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const now = useNow(5_000)
  const doc = useLiveDoc<VoteDoc>(user && /^[A-Za-z0-9]{20}$/.test(vid) ? `${votesPath(hostId)}/${vid}` : null)
  const vote = doc.data
  const [busy, setBusy] = useState<string | null>(null)
  useDocumentTitle(vote?.title)

  const back = hostId.startsWith('3') ? `/${hostId}?tab=votes` : `/${hostId}/manage`

  if (ready && !user) {
    return (
      <>
        <TopBar back="/" title="Голосування" />
        <Page nav={false}>
          <Empty icon="lock" title="Голосування бачать лише учасники" text="Увійдіть в акаунт, який бере участь у цьому голосуванні." action={<Link to={`/login?next=${encodeURIComponent(`/vote/${hostId}/${vid}`)}`} className="btn btn-primary">Увійти</Link>} />
        </Page>
      </>
    )
  }

  if (!ready || (user && doc.data === undefined && !doc.error)) {
    return (
      <>
        <TopBar back="/" title="Голосування" />
        <Page nav={false}>
          <div className="stack-lg">
            <Skeleton height={120} radius={20} />
            <Skeleton height={200} radius={20} />
          </div>
        </Page>
      </>
    )
  }

  if (!vote || !user) {
    return (
      <>
        <TopBar back="/" title="Голосування" />
        <Page nav={false}>
          <Empty icon="lock" title="Голосування не знайдено" text="Його немає або воно вас не стосується." action={<Link to="/" className="btn btn-secondary">На головну</Link>} />
        </Page>
      </>
    )
  }

  const status = voteStatus(vote, now)
  const tally = voteTally(vote)
  const isAuthor = vote.authorUid === user.uid
  const mine = vote.voters.find((voter) => voter.uid === user.uid)
  const myChoice = mine ? vote.choices[mine.key] : undefined
  const authorName = vote.voters.find((voter) => voter.key === vote.authorKey)?.name ?? 'Автор'
  const planned = status === 'closed' ? planVoteFund(vote, now) : null
  const declined = [...tally.no, ...tally.silent]
  const each = tally.yes.length > 0 ? Math.floor(vote.total / tally.yes.length) : 0

  const run = (name: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(name)
    work()
      .then(() => done && toast.show(done, 'success'))
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  const cast = (choice: VoteChoice) => run(`cast-${choice}`, () => api.voteCast({ hostId, vid: vote.id, choice }), choice === 'in' ? 'Ви берете участь' : 'Ви не берете участі')
  const mark = (key: string, choice: VoteChoice) => run(`mark-${key}`, () => api.voteMark({ hostId, vid: vote.id, key, choice }))
  const cancel = () => run('cancel', () => api.voteCancel({ hostId, vid: vote.id }).then(() => navigate(back, { replace: true })), 'Голосування скасовано')
  const createFund = () =>
    run('fund', () => api.voteFundCreate({ hostId, vid: vote.id }).then(({ fid }) => navigate(`/${fid}/manage`)), 'Збір створено')

  return (
    <>
      <TopBar back={back} title="Голосування" />
      <Page nav={false}>
        <div className="stack-lg">
          <section className="card stack">
            <div className="row-between" style={{ alignItems: 'flex-start', gap: 10 }}>
              <h1>{vote.title}</h1>
              {status === 'open' && <Chip tone="info">триває</Chip>}
              {status === 'closed' && <Chip>закрито</Chip>}
              {status === 'cancelled' && <Chip tone="danger">скасовано</Chip>}
            </div>
            <div className="num" style={{ fontSize: 28, fontWeight: 750 }}>{formatUah(vote.total)}</div>
            {vote.description && <p style={{ whiteSpace: 'pre-wrap' }}>{vote.description}</p>}
            <p className="small muted">
              {authorName} пропонує · {vote.hostTitle}
              <br />
              {status === 'open' ? `Закриється ${formatDateTime(vote.closesAt)} · залишилось ${formatLeft(vote.closesAt - now)}` : status === 'closed' ? `Закрито ${formatDateTime(vote.closesAt)}` : 'Голосування скасовано автором'}
            </p>
          </section>

          {status === 'open' && mine && !isAuthor && (
            <section className="card stack" aria-labelledby="my-vote">
              <h2 id="my-vote">Ваш голос</h2>
              <div className="row" style={{ gap: 8 }}>
                <Button block variant={myChoice === 'in' ? 'primary' : 'secondary'} loading={busy === 'cast-in'} aria-pressed={myChoice === 'in'} onClick={() => cast('in')}>
                  <Icon name="check" size={18} /> Беру участь
                </Button>
                <Button block variant={myChoice === 'out' ? 'primary' : 'secondary'} loading={busy === 'cast-out'} aria-pressed={myChoice === 'out'} onClick={() => cast('out')}>
                  <Icon name="close" size={18} /> Не беру участі
                </Button>
              </div>
              <p className="field-hint">
                {myChoice === undefined
                  ? 'Ви ще не проголосували. Якщо не встигнете до закриття, це буде «не беру участі».'
                  : 'Голос можна змінити до закриття. Голоси відкриті для всіх учасників.'}
              </p>
            </section>
          )}

          {status === 'open' && isAuthor && <Banner tone="info">Ваш голос «беру участь» ставиться автоматично. Хто не проголосує до закриття, вважається «не беру участі».</Banner>}

          <section className="card stack" aria-labelledby="split">
            <h2 id="split">{status === 'open' ? 'Поки що' : 'Підсумок'}</h2>
            <p>
              Беруть участь: <strong>{tally.yes.length}</strong> {plural(tally.yes.length, ['людина', 'людини', 'людей'])} з {vote.voters.length}
              {tally.yes.length > 1 ? (
                <>
                  . Порівну це <strong>{formatUah(each)}</strong> з кожного
                  {vote.total - each * tally.yes.length > 0 ? ` (копійки, що не діляться, лишаються автору)` : ''}.
                </>
              ) : (
                '. Поки ніхто, крім автора.'
              )}
            </p>
          </section>

          <section className="stack" aria-labelledby="yes">
            <h2 id="yes">Беруть участь ({tally.yes.length})</h2>
            <div className="card card-flush list">
              {tally.yes.map((voter) => (
                <VoterRow key={voter.key} voter={voter} vote={vote} myUid={user.uid} silent={false} canMark={isAuthor && status === 'open' && voter.uid === null} busy={busy === `mark-${voter.key}`} onMark={(choice) => mark(voter.key, choice)} />
              ))}
            </div>
          </section>

          {declined.length > 0 && (
            <section className="stack" aria-labelledby="no">
              <h2 id="no">Не беруть участі ({declined.length})</h2>
              <div className="card card-flush list">
                {declined.map((voter) => (
                  <VoterRow key={voter.key} voter={voter} vote={vote} myUid={user.uid} silent={tally.silent.includes(voter)} canMark={isAuthor && status === 'open' && voter.uid === null} busy={busy === `mark-${voter.key}`} onMark={(choice) => mark(voter.key, choice)} />
                ))}
              </div>
            </section>
          )}

          {vote.fid && (
            <section className="card stack">
              <h2>Збір створено</h2>
              <p className="muted small">Збір на тих, хто взяв участь, уже існує. Склад збору зафіксовано: подальші зміни в товаристві його не змінюють.</p>
              <Link to={isAuthor ? `/${vote.fid}/manage` : `/${vote.fid}`} className="btn btn-primary">
                Відкрити збір
              </Link>
            </section>
          )}

          {isAuthor && status === 'closed' && !vote.fid && planned && (
            <section className="card stack" aria-labelledby="make-fund">
              <h2 id="make-fund">Створити збір</h2>
              {planned.ok ? (
                <>
                  <p>
                    {planned.plan.participants.length} {plural(planned.plan.participants.length, ['учасник', 'учасники', 'учасників'])} разом з вами. Інші ({planned.plan.payers.length}) вносять по{' '}
                    <strong>{formatUah(planned.plan.each)}</strong>; ваша частка {formatUah(planned.plan.authorShare)} лишається вам. Ціль збору - {formatUah(planned.plan.target)}.
                  </p>
                  <Button block loading={busy === 'fund'} onClick={createFund}>
                    Створити збір
                  </Button>
                </>
              ) : planned.reason === 'only-author' ? (
                <Banner tone="info">Ніхто, крім вас, не погодився взяти участь, тому збір не потрібен: ви лишаєтесь єдиним учасником.</Banner>
              ) : planned.reason === 'too-small' ? (
                <Banner>Сума надто мала, щоб поділити її порівну між усіма учасниками.</Banner>
              ) : null}
            </section>
          )}

          {!isAuthor && status === 'closed' && !vote.fid && (
            <p className="muted small">Голосування закрите. Збір створить автор, а ви побачите його в «Де я учасник», якщо взяли участь.</p>
          )}

          {isAuthor && status !== 'cancelled' && !vote.fid && (
            <ConfirmButton block label="Скасувати голосування" confirmLabel="Точно скасувати? Натисніть ще раз" loading={busy === 'cancel'} onConfirm={cancel} />
          )}
        </div>
      </Page>
    </>
  )
}
