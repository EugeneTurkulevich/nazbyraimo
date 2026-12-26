import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { counterState, formatUah, isCoverMode, isNetMode, percentOf, planReserve, type FundraiserView, type MembershipDoc, type SocietyOffer } from '@zbyraika/shared'
import { api } from '../../api'
import { METHOD_LABELS, STATUS_LABELS } from '../../i18n/uk'
import { extractCode } from '../../lib/codes'
import { avatarText, counterText, formatDate, formatDateTime } from '../../lib/format'
import { linkFor, shareLink } from '../../lib/share'
import { invalidateDoc, useDoc } from '../../lib/useDoc'
import { useDocumentTitle, useNow } from '../../lib/useNow'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button, IconButton } from '../../ui/Button'
import { CoverStatus } from '../../ui/CoverStatus'
import { ForecastCard } from '../../ui/ForecastCard'
import { PeriodMatrix } from '../../ui/PeriodMatrix'
import { Chip, Cover, Empty, PageSkeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { TextArea, TextField } from '../../ui/Inputs'
import { Page, TopBar, listContainer, listItem } from '../../ui/Layout'
import { AnimatedMoney, AnimatedPercent, ProgressBar } from '../../ui/Numbers'
import { PlanSummary } from '../../ui/PlanSummary'
import { Sheet } from '../../ui/Sheet'
import { Timeline } from '../../ui/Timeline'
import { SocietyOfferSheet } from '../societies/Offer'
import { SharedFund } from './SharedFund'

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** Внески по періодах (рівень видимості «внески»): таблиця «людина × період», своя відрізняється кольором. */
function Periodic({ view, myKey, now }: { view: FundraiserView; myKey: string | null; now: number }) {
  const periodic = view.periodic
  if (!periodic) return null
  return (
    <motion.section className="card stack" variants={listItem}>
      <h2>Внески по періодах</h2>
      <PeriodMatrix schedule={periodic} rows={periodic.rows} voluntary={periodic.voluntary} size={periodic.size} now={now} myKey={myKey} />
    </motion.section>
  )
}

/** Прогноз потрібен баланс «на рахунку»: його видно лише в режимах, де «зібране» вже мінус витрати. */
function Forecast({ view, now }: { view: FundraiserView; now: number }) {
  const periodic = view.periodic
  const mode = view.target?.mode
  if (!periodic || periodic.voluntary || !view.plans || view.collected === null || !mode || !isNetMode(mode)) return null
  return (
    <motion.div variants={listItem}>
      <ForecastCard schedule={periodic} participants={periodic.rows.map((row) => ({ key: row.key, credit: row.credit }))} plans={view.plans} balance={view.collected} now={now} />
    </motion.div>
  )
}

/** Плани: заплановані витрати та їхні вікна (рівень видимості `plans`). */
function Plans({ view, now }: { view: FundraiserView; now: number }) {
  if (!view.plans) return null
  return (
    <motion.section className="card stack" variants={listItem}>
      <h2>Плани</h2>
      <div className="stack">
        {view.plans.map((plan) => (
          <PlanSummary key={plan.id} plan={plan} now={now} />
        ))}
      </div>
    </motion.section>
  )
}

/** Посилання на поповнення банок monobank, які власник дозволив показувати. */
function JarLinks({ view }: { view: FundraiserView }) {
  if (!view.jars) return null
  return (
    <motion.section className="card stack" variants={listItem}>
      <h2>Поповнити банку</h2>
      <div className="stack" style={{ gap: 8 }}>
        {view.jars.map((jar) => (
          <a key={jar.url} className="btn" href={jar.url} target="_blank" rel="noopener noreferrer">
            <Icon name="jar" size={20} /> {jar.title}
          </a>
        ))}
      </div>
    </motion.section>
  )
}

function Hero({ view, now }: { view: FundraiserView; now: number }) {
  const target = view.target?.amount ?? null
  const collected = view.collected
  const percent = collected !== null ? percentOf(collected, target) : null
  const remaining = collected !== null && target !== null ? Math.max(0, target - collected) : null
  const reached = percent !== null && percent >= 100
  const counter = view.period
    ? counterText(counterState({ status: view.status, startsAt: view.period.startsAt, deadlineAt: view.period.deadlineAt, completedAt: view.period.completedAt }, now))
    : null
  const mode = view.target?.mode ?? 'fixed'

  return (
    <motion.section className="hero" aria-label="Прогрес збору" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}>
      <div className="row-between" style={{ marginBottom: 6 }}>
        <span className="hero-label">{collected === null ? 'Сума' : mode === 'fixed' ? 'Зібрано' : 'На рахунку'}</span>
        <div className="row" style={{ gap: 6 }}>
          {reached && (
            <motion.span className="hero-chip gold" initial={{ scale: 0, rotate: -20 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 380, damping: 14, delay: 1.2 }}>
              <Icon name="sparkles" size={14} /> Ціль досягнута
            </motion.span>
          )}
          {view.status === 'completed' && <span className="hero-chip">{STATUS_LABELS.completed}</span>}
        </div>
      </div>

      {collected === null ? (
        <div className="row" style={{ gap: 10, padding: '6px 0 2px' }}>
          <Icon name="lock" size={28} />
          <div>
            <div style={{ fontWeight: 750, fontSize: 18 }}>Сума прихована</div>
            <div className="hero-sub">Організатор показує її лише учасникам</div>
          </div>
        </div>
      ) : (
        <>
          <div className="hero-num">
            <AnimatedMoney value={collected} />
          </div>
          {isCoverMode(mode) && (
            <CoverStatus balance={collected} reserve={mode === 'cover_reserve' && view.plans ? planReserve(view.plans, now) : 0} audienceSize={view.audienceSize} />
          )}
          {target !== null && (
            <div className="hero-sub">
              з <AnimatedMoney value={target} />
            </div>
          )}
          {percent !== null && (
            <div style={{ marginTop: 16 }} className="stack">
              <ProgressBar percent={percent} label="Виконання цілі" />
              <div className="row-between">
                <span className="hero-chip">
                  <AnimatedPercent value={percent} />
                </span>
                {remaining !== null && !reached && (
                  <span className="hero-sub">
                    Залишилось <strong className="num"><AnimatedMoney value={remaining} from={target ?? 0} /></strong>
                  </span>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {(counter || view.period) && (
        <>
          <div className="hero-divider" />
          <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
            {counter && (
              <span className={`hero-chip ${counter.tone === 'warning' ? 'warn' : ''}`}>
                <Icon name="calendar" size={14} /> {counter.text}
              </span>
            )}
            {view.period && (
              <span className="hero-sub small">
                {formatDate(view.period.startsAt)}
                {view.period.deadlineAt !== null && <> - {formatDate(view.period.deadlineAt)}</>}
              </span>
            )}
          </div>
        </>
      )}
    </motion.section>
  )
}

function Contributors({ view, myKey }: { view: FundraiserView; myKey: string | null }) {
  const rows = view.contributors ?? []
  const max = Math.max(1, ...rows.map((r) => r.sum))
  const anon = view.anonSum ?? 0
  const total = rows.length + (anon > 0 ? 1 : 0)
  if (total === 0) return null
  return (
    <motion.section className="card card-flush" variants={listItem}>
      <div className="row-between" style={{ padding: '16px 16px 6px' }}>
        <h2>Хто скільки вніс</h2>
        <Chip>{total}</Chip>
      </div>
      <div className="list">
        {rows.map((row, i) => {
          const me = row.key === myKey
          return (
            <motion.div key={row.key} className={`bar-row ${me ? 'me glow-once' : ''}`} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.05 * Math.min(i, 8), duration: 0.35 }}>
              <div className="row-between">
                <div className="row" style={{ minWidth: 0 }}>
                  <div className="avatar" style={{ width: 34, height: 34, borderRadius: 12, fontSize: 13, flex: 'none' }}>{avatarText(row.name)}</div>
                  <div style={{ minWidth: 0 }}>
                    <div className="truncate" style={{ fontWeight: 650 }}>{row.name}</div>
                    {me && <Chip tone="warning">Ваш внесок</Chip>}
                  </div>
                </div>
                <strong className="num">{formatUah(row.sum)}</strong>
              </div>
              <div className="bar-track">
                <motion.div className="bar-fill" initial={{ width: 0 }} animate={{ width: `${(row.sum / max) * 100}%` }} transition={{ duration: 0.8, delay: 0.1 + 0.04 * Math.min(i, 8), ease: [0.22, 1, 0.36, 1] }} />
              </div>
            </motion.div>
          )
        })}
        {anon > 0 && (
          <div className="bar-row">
            <div className="row-between">
              <span className="muted" style={{ fontWeight: 650 }}>Анонімно</span>
              <strong className="num">{formatUah(anon)}</strong>
            </div>
          </div>
        )}
      </div>
    </motion.section>
  )
}

function Recent({ view }: { view: FundraiserView }) {
  const items = view.recent ?? []
  if (items.length === 0) return null
  return (
    <motion.section className="card card-flush" variants={listItem}>
      <h2 style={{ padding: '16px 16px 6px' }}>Останні внески</h2>
      <div className="list">
        {items.slice(0, 8).map((item, i) => (
          <div key={`${item.at}-${i}`} className="list-row">
            <div className="avatar">
              <Icon name={item.method === 'cash' ? 'cash' : item.method === 'jar' ? 'jar' : item.method === 'offset' ? 'coin' : 'card'} />
            </div>
            <div className="grow">
              <div style={{ fontWeight: 650 }}>{item.name ?? 'Анонімно'}</div>
              <div className="small muted">
                {formatDateTime(item.at)}
                {item.method && ` · ${METHOD_LABELS[item.method]}`}
              </div>
            </div>
            <strong className="num">{formatUah(item.amount)}</strong>
          </div>
        ))}
      </div>
    </motion.section>
  )
}

function Expenses({ view }: { view: FundraiserView }) {
  const items = view.expenses
  if (items === null && view.spent === null) return null
  return (
    <motion.section className="card card-flush" variants={listItem}>
      <div className="row-between" style={{ padding: '16px 16px 6px' }}>
        <h2>Витрати</h2>
        {view.spent !== null && <strong className="num">{formatUah(view.spent)}</strong>}
      </div>
      {items && items.length === 0 && <p className="muted small" style={{ padding: '0 16px 16px' }}>Витрат поки немає.</p>}
      <div className="list">
        {(items ?? []).map((expense) => (
          <div key={expense.id} className="list-row" style={{ alignItems: 'flex-start' }}>
            <div className="avatar">
              <Icon name="receipt" />
            </div>
            <div className="grow stack" style={{ gap: 4 }}>
              <div className="row-between">
                <span style={{ fontWeight: 650 }}>{expense.title}</span>
                <strong className="num">{formatUah(expense.amount)}</strong>
              </div>
              {expense.description && <p className="small muted">{expense.description}</p>}
              <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                <span className="small faint">{formatDate(expense.at)}</span>
                {expense.state === 'unconfirmed' && <Chip tone="warning">очікує підтвердження</Chip>}
                {expense.links.map((link) => (
                  <a key={link} className="chip chip-info" href={link} target="_blank" rel="noopener noreferrer nofollow">
                    <Icon name="external" size={13} /> {hostOf(link)}
                  </a>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    </motion.section>
  )
}

function Unpaid({ view }: { view: FundraiserView }) {
  const items = view.unpaid
  if (!items) return null
  return (
    <motion.section className="card" variants={listItem}>
      <div className="row-between" style={{ marginBottom: 10 }}>
        <h2>Ще не здали</h2>
        <Chip tone={items.length === 0 ? 'success' : 'warning'}>{items.length}</Chip>
      </div>
      {items.length === 0 ? (
        <p className="muted">Усі здали. Дякуємо!</p>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {items.slice(0, 80).map((p) => (
            <span key={p.key} className="chip">{p.name}</span>
          ))}
          {items.length > 80 && <span className="small muted">і ще {items.length - 80}</span>}
        </div>
      )}
    </motion.section>
  )
}

function JoinSheet({ open, onClose, fid, onJoined }: { open: boolean; onClose: () => void; fid: string; onJoined: () => void }) {
  const toast = useToast()
  const navigate = useNavigate()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [offer, setOffer] = useState<{ offer: SocietyOffer; code: string; fid: string } | null>(null)
  const finish = (target: string) => {
    onClose()
    if (target === fid) onJoined()
    else navigate(`/${target}`)
  }
  const submit = async () => {
    const code = extractCode(value)
    if (!code || !code.startsWith('2')) {
      toast.show('Це не схоже на код із чека. Він починається з цифри 2', 'error')
      return
    }
    setBusy(true)
    try {
      const result = await api.receiptClaim({ code })
      toast.show(result.joined ? (result.fids.length > 1 ? `Ви приєдналися до зборів: ${result.fids.length}` : 'Ви приєдналися до збору') : 'Ви вже учасник', 'success')
      // Платіж привʼязано до імені в товаристві: пропонуємо підтвердити участь (розділ 17.4).
      if (result.offer) setOffer({ offer: result.offer, code, fid: result.fid })
      else finish(result.fid)
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
    <Sheet open={open && !offer} onClose={onClose} title="Приєднатись за кодом">
      <div className="stack">
        <p className="muted">Код або посилання з чека, який вам видав організатор після внеску. Учасникам відкривається більше даних.</p>
        <TextField label="Код із чека" placeholder="2abc…" value={value} onChange={(event) => setValue(event.target.value)} autoCapitalize="off" autoCorrect="off" autoFocus />
        <Button block loading={busy} disabled={!value.trim()} onClick={() => void submit()}>
          Приєднатись
        </Button>
      </div>
    </Sheet>
    <SocietyOfferSheet
      offer={offer?.offer ?? null}
      code={offer?.code ?? ''}
      onDone={(sid) => {
        const target = offer?.fid ?? fid
        setOffer(null)
        if (sid) {
          onClose()
          navigate(`/${sid}`)
        } else finish(target)
      }}
    />
    </>
  )
}

function ReportSheet({ open, onClose, targetId }: { open: boolean; onClose: () => void; targetId: string }) {
  const toast = useToast()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <Sheet open={open} onClose={onClose} title="Поскаржитись">
      <div className="stack">
        <p className="muted">Опишіть, що не так (шахрайство, недостовірні дані, образливий вміст). Скаргу розгляне адміністратор додатку.</p>
        <TextArea label="Причина" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} />
        <Button
          block
          variant="danger"
          loading={busy}
          disabled={reason.trim().length < 5}
          onClick={() => {
            setBusy(true)
            api
              .reportSubmit({ targetId, reason })
              .then(() => {
                toast.show('Дякуємо, скаргу надіслано', 'success')
                setReason('')
                onClose()
              })
              .catch(toast.error)
              .finally(() => setBusy(false))
          }}
        >
          Надіслати скаргу
        </Button>
      </div>
    </Sheet>
  )
}

/** «Додати до моїх»: особиста відмітка в списку «Де я учасник» (організатор її не бачить). */
function MyListToggle({ fid, marked, onChanged }: { fid: string; marked: boolean; onChanged: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const run = (action: () => Promise<unknown>, message: string) => {
    setBusy(true)
    action()
      .then(() => {
        toast.show(message, 'success')
        onChanged()
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }
  return marked ? (
    <>
      <Chip tone="info" icon="check">У вашому списку</Chip>
      <Button size="sm" variant="secondary" loading={busy} onClick={() => run(() => api.membershipRemove({ fid }), 'Прибрано зі списку')}>
        Прибрати
      </Button>
    </>
  ) : (
    <Button size="sm" variant="secondary" loading={busy} onClick={() => run(() => api.membershipAdd({ fid }), 'Додано до вашого списку «Де я учасник»')}>
      <Icon name="plus" size={16} /> Додати до моїх
    </Button>
  )
}

export function FundraiserPage({ fid }: { fid: string }) {
  const { user, ready } = useAuth()
  const toast = useToast()
  const now = useNow()
  const pub = useDoc<FundraiserView>(`fundraisers/${fid}/views/public`)
  const isOwner = !!user && pub.data?.ownerUid === user.uid
  const membership = useDoc<MembershipDoc>(user && pub.data && !isOwner ? `users/${user.uid}/memberships/${fid}` : null, 5 * 60_000)
  // Ручна відмітка («Де я учасник») не відкриває даних для учасників: справжня участь - лише після приєднання за чеком.
  const marked = membership.data?.source === 'manual'
  const isMember = !!membership.data && !marked
  const part = useDoc<FundraiserView>(isOwner || isMember ? `fundraisers/${fid}/views/participants` : null)
  const view = part.data ?? pub.data
  const [joinOpen, setJoinOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [ctaReady, setCtaReady] = useState(false)

  useDocumentTitle(view?.title)
  useEffect(() => {
    const timer = window.setTimeout(() => setCtaReady(true), 1000)
    return () => window.clearTimeout(timer)
  }, [])

  const share = async () => {
    const result = await shareLink(linkFor(fid), view?.title ?? 'Збір')
    if (result === 'copied') toast.show('Посилання скопійовано', 'success')
  }

  const refreshAfterJoin = () => {
    if (user) invalidateDoc(`users/${user.uid}/memberships/${fid}`, `fundraisers/${fid}/views/participants`)
    membership.refresh()
  }

  if (pub.loading || (!ready && !pub.data)) {
    return (
      <>
        <TopBar back="/" />
        <Page nav={false}>
          <PageSkeleton />
        </Page>
      </>
    )
  }

  if (!view) {
    return (
      <>
        <TopBar back="/" />
        <Page nav={false}>
          <Empty icon="search" title="Збір не знайдено" text="Перевірте посилання: можливо, його скопіювали не повністю." action={<Link to="/" className="btn btn-secondary">На головну</Link>} />
        </Page>
      </>
    )
  }

  if (view.status === 'deleted') {
    return (
      <>
        <TopBar back="/" />
        <Page nav={false}>
          <Empty icon="trash" title="Збір видалено" text="Автор видалив цей збір." action={<Link to="/" className="btn btn-secondary">На головну</Link>} />
        </Page>
      </>
    )
  }

  if (view.status === 'blocked') {
    return (
      <>
        <TopBar back="/" />
        <Page nav={false}>
          <Empty icon="shield" title="Збір заблоковано" text="Адміністратор додатку обмежив доступ до цього збору." action={<Link to="/" className="btn btn-secondary">На головну</Link>} />
        </Page>
      </>
    )
  }

  // Спільний збір бачать лише учасники товариства (розділ 21): гість і сторонні бачать лише пояснення.
  if (view.membersOnly) {
    if ((isOwner || isMember) && part.loading) {
      return (
        <>
          <TopBar back="/" />
          <Page nav={false}>
            <PageSkeleton />
          </Page>
        </>
      )
    }
    return (
      <>
        <TopBar back="/" />
        <Page nav={false}>
          <Empty
            icon="lock"
            title="Збір для учасників товариства"
            text="Це спільний збір товариства: його бачать лише учасники. Увійдіть в акаунт, який є учасником товариства."
            action={user ? <Link to="/" className="btn btn-secondary">На головну</Link> : <Link to={`/login?next=/${fid}`} className="btn btn-primary">Увійти</Link>}
          />
        </Page>
      </>
    )
  }

  const showJoin = !isOwner && !isMember
  const myKey = membership.data?.participant?.key ?? null
  const hasExtras = Boolean(view.timeline?.length) || Boolean(view.contributors?.length) || (view.anonSum ?? 0) > 0 || Boolean(view.recent?.length) || view.expenses !== null || view.spent !== null || view.unpaid !== null || view.plans !== null || view.periodic !== null

  return (
    <>
      <TopBar
        back="/"
        right={
          <>
            <IconButton label="Поділитись" onClick={() => void share()}>
              <Icon name="share" />
            </IconButton>
            {isOwner ? (
              <Link to={`/${fid}/manage`} className="btn btn-sm btn-secondary">
                <Icon name="settings" size={18} /> Керувати
              </Link>
            ) : (
              <IconButton label="Поскаржитись" onClick={() => setReportOpen(true)}>
                <Icon name="flag" />
              </IconButton>
            )}
          </>
        }
      />
      <Page nav={false}>
        <div className="stack-lg" style={{ paddingBottom: showJoin ? 80 : 0 }}>
          <Cover url={view.coverUrl} title={view.title}>
            <div className="cover-title">{view.title}</div>
          </Cover>

          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            {isOwner && <Chip tone="info" icon="user">Ваш збір</Chip>}
            {isMember && <Chip tone="success" icon="check">Ви учасник</Chip>}
            {user && !isOwner && !isMember && <MyListToggle fid={fid} marked={marked} onChanged={refreshAfterJoin} />}
            {view.audienceLabel && !view.shared && <Chip icon="users">Для учасників: {view.audienceLabel}</Chip>}
            {view.shared && <Chip tone="info" icon="users">Спільний збір товариства</Chip>}
          </div>

          {view.description && <p style={{ whiteSpace: 'pre-wrap' }}>{view.description}</p>}

          {view.shared ? <SharedFund view={view} fid={fid} /> : <Hero view={view} now={now} />}

          <motion.div className="stack-lg" variants={listContainer} initial="hidden" animate="show">
            <JarLinks view={view} />
            <Plans view={view} now={now} />
            <Forecast view={view} now={now} />
            <Periodic view={view} myKey={myKey} now={now} />
            {view.timeline && view.timeline.length > 0 && (
              <motion.section className="card" variants={listItem}>
                <h2 style={{ marginBottom: 10 }}>Динаміка</h2>
                <Timeline points={view.timeline} target={view.target?.amount ?? null} />
              </motion.section>
            )}
            <Contributors view={view} myKey={myKey} />
            <Recent view={view} />
            <Unpaid view={view} />
            {!view.shared && <Expenses view={view} />}
            {!hasExtras && showJoin && (
              <motion.div className="card" variants={listItem}>
                <Empty icon="lock" title="Більше даних - для учасників" text="Після внеску організатор видає код із чека. З ним ви побачите динаміку, внески та витрати, якщо організатор їх відкрив." />
              </motion.div>
            )}
          </motion.div>

          <button type="button" className="faint small center" onClick={() => setReportOpen(true)} style={{ alignSelf: 'center' }}>
            Поскаржитись на цей збір
          </button>
        </div>
      </Page>

      <AnimatePresence>
        {showJoin && ctaReady && (
          <div className="cta-float">
            <motion.div initial={{ y: 120, opacity: 0, scale: 0.92 }} animate={{ y: 0, opacity: 1, scale: 1 }} exit={{ y: 120, opacity: 0 }} transition={{ type: 'spring', stiffness: 260, damping: 20 }} style={{ position: 'relative' }}>
              <div className="pulse-ring" style={{ borderRadius: 16 }} />
              {user ? (
                <Button block onClick={() => setJoinOpen(true)}>
                  <Icon name="link" size={20} /> Приєднатись за кодом з чека
                </Button>
              ) : (
                <Link to={`/login?next=/${fid}`} className="btn btn-block">
                  <Icon name="link" size={20} /> Увійти й приєднатись
                </Link>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <JoinSheet open={joinOpen} onClose={() => setJoinOpen(false)} fid={fid} onJoined={refreshAfterJoin} />
      <ReportSheet open={reportOpen} onClose={() => setReportOpen(false)} targetId={fid} />
    </>
  )
}
