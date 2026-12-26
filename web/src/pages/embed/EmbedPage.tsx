import { orderBy } from 'firebase/firestore'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useLocation, useParams } from 'react-router'
import { formatUah, parseId, percentOf, type CollectionView, type FundraiserView, type MembershipDoc } from '@zbyraika/shared'
import { EMBED_ME, EMBED_MESSAGE, parseEmbedParams, type EmbedTheme } from '../../lib/embed'
import { useDoc, usePagedList } from '../../lib/useDoc'
import { useAuth } from '../../state/AuthContext'
import { Button } from '../../ui/Button'
import { Chip, Cover, Empty, Skeleton } from '../../ui/Feedback'
import { FundraiserCard } from '../../ui/FundraiserCard'
import { Icon } from '../../ui/Icon'
import { TextField } from '../../ui/Inputs'
import { ProgressBar } from '../../ui/Numbers'
import { GoogleLogo } from '../Login'

/**
 * Оболонка віджета: тема з параметра, прозорий фон, висота вмісту повідомляється батьківській сторінці
 * (`embed.js` підганяє нею iframe). Усі переходи з віджета відкриваються в новому вікні.
 */
function EmbedShell({ theme, children }: { theme: EmbedTheme; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const html = document.documentElement
    html.classList.add('embed')
    if (theme === 'auto') delete html.dataset.theme
    else html.dataset.theme = theme
    return () => {
      html.classList.remove('embed')
      delete html.dataset.theme
    }
  }, [theme])

  useEffect(() => {
    const node = ref.current
    if (!node || window.parent === window) return
    const post = () => window.parent.postMessage({ type: EMBED_MESSAGE, height: Math.ceil(node.getBoundingClientRect().height) }, '*')
    post()
    const observer = new ResizeObserver(post)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="embed-root" ref={ref}>
      {children}
      <a className="embed-brand" href="/" target="_blank" rel="noopener noreferrer">
        Збирайка ↗
      </a>
    </div>
  )
}

const external = { target: '_blank', rel: 'noopener noreferrer' } as const

function Unavailable() {
  return (
    <div className="card">
      <Empty icon="shield" title="Недоступно" text="Збір чи колекцію не знайдено, або доступ до них обмежено." />
    </div>
  )
}

function Loading() {
  return (
    <div className="stack" aria-busy="true" aria-label="Завантаження">
      <Skeleton height={120} radius={20} />
      <Skeleton height={64} radius={20} />
    </div>
  )
}

function JarButtons({ jars }: { jars: { title: string; url: string }[] | null | undefined }) {
  if (!jars || jars.length === 0) return null
  return (
    <div className="stack" style={{ gap: 8 }}>
      {jars.map((jar) => (
        <a key={jar.url} className="btn btn-secondary btn-block" href={jar.url} {...external}>
          <Icon name="jar" size={20} /> Поповнити: {jar.title}
        </a>
      ))}
    </div>
  )
}

function EmbedFundraiser({ fid, compact }: { fid: string; compact: boolean }) {
  const pub = useDoc<FundraiserView>(`fundraisers/${fid}/views/public`, 5 * 60_000)
  if (pub.loading) return <Loading />
  const view = pub.data
  if (!view || view.status === 'blocked' || view.status === 'deleted') return <Unavailable />

  const collected = view.collected
  const target = view.target?.amount ?? null
  const percent = collected !== null && target !== null ? percentOf(collected, target) : null
  return (
    <div className="card stack">
      {compact ? <h2>{view.title}</h2> : <Cover url={view.coverUrl} title={view.title}><div className="cover-title">{view.title}</div></Cover>}
      {!compact && view.description && <p className="muted embed-clamp">{view.description}</p>}
      {collected !== null ? (
        <div className="stack" style={{ gap: 8 }}>
          <div className="row-between">
            <strong className="num" style={{ fontSize: 22 }}>{formatUah(collected)}</strong>
            <span className="small muted num">{target !== null ? `з ${formatUah(target)}` : 'без цілі'}</span>
          </div>
          {percent !== null && <ProgressBar percent={percent} onSurface label={`${view.title}: ${Math.round(percent)}%`} />}
        </div>
      ) : (
        <span className="small muted">Сума прихована організатором</span>
      )}
      {view.status === 'completed' && <Chip tone="success">Завершено</Chip>}
      <JarButtons jars={view.jars} />
      <a className="btn btn-primary btn-block" href={`/${fid}`} {...external}>
        Відкрити збір
      </a>
    </div>
  )
}

function EmbedCollection({ cid, compact }: { cid: string; compact: boolean }) {
  const pub = useDoc<CollectionView>(`collections/${cid}/views/public`, 5 * 60_000)
  if (pub.loading) return <Loading />
  const view = pub.data
  if (!view) return <Unavailable />
  return (
    <>
      <div className="stack" style={{ gap: 6 }}>
        <h2>{view.title}</h2>
        {!compact && view.description && <p className="muted embed-clamp">{view.description}</p>}
        {view.combinedSum !== null && (
          <div className="small muted">
            Разом зібрано <strong className="num" style={{ color: 'var(--text)' }}>{formatUah(view.combinedSum)}</strong>
          </div>
        )}
      </div>
      <JarButtons jars={view.jars} />
      {view.cards.length === 0 ? (
        <p className="muted small">У колекції ще немає зборів.</p>
      ) : (
        <div className="stack">
          {view.cards.map((card) => (
            <FundraiserCard key={card.id} to={`/${card.id}`} external title={card.title} status={card.status} collected={card.collected} target={card.target} coverUrl={compact ? null : card.coverUrl} />
          ))}
        </div>
      )}
    </>
  )
}

/** Вхід прямо у віджеті: браузери не діляться сесією між вкладкою застосунку й iframe на стороньому сайті. */
function SignIn() {
  const { signInEmail, signInGoogle } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState<'email' | 'google' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = async (kind: 'email' | 'google', action: () => Promise<void>) => {
    setBusy(kind)
    setError(null)
    try {
      await action()
    } catch (e) {
      const message = e instanceof Error ? e.message : ''
      if (message) setError(message)
    } finally {
      setBusy(null)
    }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run('email', () => signInEmail(email, password))
  }

  return (
    <div className="card stack">
      <Empty icon="lock" title="Ви не авторизовані" text="Увійдіть у Збирайку, щоб побачити збори, у яких ви учасник." />
      <form className="stack" onSubmit={submit} noValidate>
        <TextField label="Email" type="email" autoComplete="email" inputMode="email" value={email} onChange={(event) => setEmail(event.target.value)} />
        <TextField label="Пароль" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} error={error} />
        <Button type="submit" block loading={busy === 'email'} disabled={!email || !password}>
          Увійти
        </Button>
      </form>
      <Button variant="secondary" block loading={busy === 'google'} onClick={() => void run('google', signInGoogle)} style={{ background: 'var(--surface)', border: '1.5px solid var(--border)' }}>
        <GoogleLogo /> Продовжити з Google
      </Button>
      <a className="small center" style={{ color: 'var(--primary)', fontWeight: 650 }} href="/login" {...external}>
        Ще немає акаунта? Зареєструватись
      </a>
    </div>
  )
}

function MemberList({ uid }: { uid: string }) {
  const list = usePagedList<MembershipDoc>(`users/${uid}/memberships`, [orderBy('joinedAt', 'desc')], uid)
  if (list.loading) return <Skeleton height={64} radius={16} />
  if (list.items.length === 0) {
    return <p className="muted small">Поки жодного. Приєднайтесь до збору за кодом із чека або додайте збір у список у Збирайці.</p>
  }
  return (
    <div className="stack">
      <div className="card card-flush list">
        {list.items.map((m) => (
          <a key={m.fid} className="list-row" href={`/${m.fid}`} {...external} style={{ color: 'inherit' }}>
            <div className="avatar">
              <Icon name="users" />
            </div>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="truncate" style={{ fontWeight: 650 }}>{m.title}</div>
              <div className="small muted">{m.participant ? m.participant.name : m.source === 'manual' ? 'Відмітка в списку' : 'Ви учасник'}</div>
            </div>
            {m.source === 'manual' && <Chip>відмічено</Chip>}
            {m.source === 'society' && <Chip tone="info">через товариство</Chip>}
            <Icon name="chevron-right" className="faint" />
          </a>
        ))}
      </div>
      {list.hasMore && (
        <Button variant="secondary" loading={list.loadingMore} onClick={list.loadMore}>
          Показати ще
        </Button>
      )}
    </div>
  )
}

/** Універсальний віджет «Де я учасник»: кожен, хто залогінений, бачить свій список; решта - плашку з входом. */
function EmbedMe() {
  const { user, ready, signOut } = useAuth()
  if (!ready) return <Loading />
  if (!user) return <SignIn />
  return (
    <>
      <div className="row-between">
        <h2>Де я учасник</h2>
        <button type="button" className="small muted" onClick={() => void signOut()}>
          Вийти
        </button>
      </div>
      <MemberList uid={user.uid} />
    </>
  )
}

/** Маршрути `/embed/me`, `/embed/0…` (збір) і `/embed/1…` (колекція). */
export function EmbedRoute() {
  const { code = '' } = useParams()
  const { search } = useLocation()
  const { theme, compact } = parseEmbedParams(search)
  const parsed = parseId(code)

  let content: ReactNode
  if (code === EMBED_ME) content = <EmbedMe />
  else if (parsed?.type === 'fundraiser') content = <EmbedFundraiser key={parsed.id} fid={parsed.id} compact={compact} />
  else if (parsed?.type === 'collection') content = <EmbedCollection key={parsed.id} cid={parsed.id} compact={compact} />
  else content = <Unavailable />

  return <EmbedShell theme={theme}>{content}</EmbedShell>
}
