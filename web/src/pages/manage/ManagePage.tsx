import { motion } from 'motion/react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { audienceSize, counterState, formatUah, isCoverMode, percentOf, progressAmount, reserveOf, type FundraiserDoc } from '@zbyraika/shared'
import { api } from '../../api'
import { counterText } from '../../lib/format'
import { linkFor, shareLink, copyText } from '../../lib/share'
import { useLiveDoc } from '../../lib/useDoc'
import { useDocumentTitle, useNow } from '../../lib/useNow'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton, IconButton } from '../../ui/Button'
import { CoverStatus } from '../../ui/CoverStatus'
import { ForecastCard } from '../../ui/ForecastCard'
import { Banner, Chip, Empty, PageSkeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { Page, Tabs, TopBar, listContainer, listItem } from '../../ui/Layout'
import { AnimatedMoney, AnimatedPercent, ProgressBar } from '../../ui/Numbers'
import { ExpensesTab } from './ExpensesTab'
import { JournalTab } from './JournalTab'
import { matrixRows } from './PeriodicAdmin'
import { PaymentsTab } from './PaymentsTab'
import { PlansTab } from './PlansTab'
import { PeopleTab } from './PeopleTab'
import { SettingsTab } from './SettingsTab'
import { AddExpenseSheet, AddPaymentSheet } from './sheets'
import { TrashedFundraiser } from './Trash'

type TabId = 'overview' | 'payments' | 'expenses' | 'plans' | 'people' | 'settings' | 'journal'
const TAB_IDS: TabId[] = ['overview', 'payments', 'expenses', 'plans', 'people', 'settings', 'journal']
/** У спільному зборі товариства внески й витрати ведуть учасники на сторінці збору, тож тут лише огляд, учасники, налаштування й журнал. */
const SHARED_TABS: TabId[] = ['overview', 'people', 'settings', 'journal']

function Overview({ f, goTo }: { f: FundraiserDoc; goTo: (tab: TabId) => void }) {
  const toast = useToast()
  const now = useNow()
  const [addPayment, setAddPayment] = useState(false)
  const [addExpense, setAddExpense] = useState(false)
  const [busy, setBusy] = useState(false)
  const cover = isCoverMode(f.target.mode)
  // У режимах покриття витрат від'ємний баланс і є головним числом, тому його не обрізаємо.
  const collected = cover ? progressAmount(f) : Math.max(0, progressAmount(f))
  const percent = percentOf(collected, f.target.amount)
  const counter = counterText(counterState(f, now))
  const url = linkFor(f.id)
  const balance = f.totals.collected - f.totals.spent

  const toggleStatus = () => {
    setBusy(true)
    api
      .fundraiserSetStatus({ fid: f.id, status: f.status === 'completed' ? 'active' : 'completed' })
      .then(() => toast.show(f.status === 'completed' ? 'Збір відновлено' : 'Збір завершено', 'success'))
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <motion.div className="stack-lg" variants={listContainer} initial="hidden" animate="show">
      <motion.section variants={listItem} className="hero">
        <div className="row-between">
          <span className="hero-label">{f.target.mode === 'fixed' ? 'Зібрано' : 'На рахунку'}</span>
          <span className={`hero-chip ${counter.tone === 'warning' ? 'warn' : ''}`}>
            <Icon name="calendar" size={14} /> {counter.text}
          </span>
        </div>
        <div className="hero-num">
          <AnimatedMoney value={collected} />
        </div>
        {cover && <CoverStatus balance={collected} reserve={reserveOf(f, now)} audienceSize={f.audience && !f.shared ? audienceSize(f.audience) : null} />}
        {f.target.amount !== null && (
          <>
            <div className="hero-sub">
              з <AnimatedMoney value={f.target.amount} />
            </div>
            <div className="stack" style={{ marginTop: 14 }}>
              <ProgressBar percent={percent ?? 0} label="Виконання цілі" />
              <span className="hero-chip" style={{ alignSelf: 'flex-start' }}>
                <AnimatedPercent value={percent ?? 0} />
              </span>
            </div>
          </>
        )}
      </motion.section>

      {f.recurring && f.audience?.kind === 'list' && (f.plans ?? []).length > 0 && (
        <motion.div variants={listItem}>
          <ForecastCard
            schedule={f.recurring}
            participants={matrixRows(f).map((row) => ({ key: row.key, credit: row.credit }))}
            plans={f.plans ?? []}
            balance={f.totals.collected - f.totals.spent}
            now={now}
          />
        </motion.div>
      )}

      {f.pending > 0 && (
        <motion.button variants={listItem} type="button" className="banner" onClick={() => goTo('payments')} style={{ textAlign: 'left', width: '100%', position: 'relative' }} whileTap={{ scale: 0.98 }}>
          <div className="pulse-ring" style={{ borderRadius: 16, borderColor: 'var(--warning)' }} />
          <Icon name="inbox" />
          <div className="grow">
            <strong>Є нерозібрані операції з банки: {f.pending}</strong>
            <div className="small muted">Підтвердіть або відхиліть, щоб облік був точним.</div>
          </div>
          <Icon name="chevron-right" />
        </motion.button>
      )}

      {f.shared ? (
        <motion.section variants={listItem} className="card stack">
          <div className="row" style={{ gap: 8 }}>
            <Icon name="users" />
            <h3>Спільний збір товариства</h3>
          </div>
          <p className="muted small">
            Збір на товаристві, а не на вас: учасники самі додають витрати (з платником і поділом) і передають гроші одне одному, а кожна передача записується з тим, кому саме. Окремого рахунку немає, усе об'єднується з балансом товариства.
          </p>
          <Link to={`/${f.id}`} className="btn btn-primary">
            <Icon name="receipt" size={20} /> Відкрити збір: витрати й передачі
          </Link>
        </motion.section>
      ) : (
        <motion.div variants={listItem} className="row">
          <Button className="grow" onClick={() => setAddPayment(true)} disabled={f.status === 'completed'}>
            <Icon name="plus" size={20} /> Внесок
          </Button>
          <Button className="grow" variant="secondary" onClick={() => setAddExpense(true)} disabled={f.status === 'completed'}>
            <Icon name="receipt" size={20} /> Витрата
          </Button>
        </motion.div>
      )}
      {f.status === 'completed' && <Banner tone="info">{f.shared ? 'Збір завершено, витрати й передачі грошей не приймаються.' : 'Збір завершено, внески не приймаються.'} Відновіть його нижче, щоб продовжити.</Banner>}

      <motion.div variants={listItem} className="stat-grid">
        {f.shared ? (
          <>
            <div className="stat">
              <div className="stat-label">Витрат</div>
              <div className="stat-value num">{f.shared.expenses}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Передач грошей</div>
              <div className="stat-value num">{f.shared.transfers}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Витрачено</div>
              <div className="stat-value num">{formatUah(f.totals.spent)}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Ще треба передати</div>
              <div className="stat-value num" style={{ color: balance < 0 ? 'var(--danger)' : undefined }}>{formatUah(Math.max(0, -balance))}</div>
            </div>
          </>
        ) : (
          <>
            <div className="stat">
              <div className="stat-label">Внесків</div>
              <div className="stat-value num">{f.totals.paymentsCount}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Витрачено</div>
              <div className="stat-value num">{formatUah(f.totals.spent)}</div>
            </div>
            <div className="stat" style={{ gridColumn: '1 / -1' }}>
              <div className="stat-label">Залишок</div>
              <div className="stat-value num" style={{ color: balance < 0 ? 'var(--danger)' : undefined }}>{formatUah(balance)}</div>
            </div>
          </>
        )}
      </motion.div>

      <motion.section variants={listItem} className="card stack">
        <div className="row">
          <Icon name="link" />
          <h3>Посилання на збір</h3>
        </div>
        <div className="code-box">{url}</div>
        <div className="row">
          <Button variant="secondary" size="sm" className="grow" onClick={() => void copyText(url).then((ok) => toast.show(ok ? 'Посилання скопійовано' : 'Не вдалося скопіювати', ok ? 'success' : 'error'))}>
            <Icon name="copy" size={18} /> Копіювати
          </Button>
          <Button size="sm" className="grow" onClick={() => void shareLink(url, f.title).then((r) => r === 'copied' && toast.show('Посилання скопійовано', 'success'))}>
            <Icon name="share" size={18} /> Поділитись
          </Button>
        </div>
        <Link to={`/${f.id}`} className="small" style={{ fontWeight: 700 }}>
          Переглянути як відвідувач
        </Link>
      </motion.section>

      {f.recentPayments.length > 0 && (
        <motion.section variants={listItem} className="card card-flush">
          <div className="row-between" style={{ padding: '16px 16px 6px' }}>
            <h3>Останні внески</h3>
            <button type="button" className="small" style={{ color: 'var(--primary)', fontWeight: 700 }} onClick={() => goTo('payments')}>
              Усі
            </button>
          </div>
          <div className="list">
            {f.recentPayments.slice(0, 4).map((p) => (
              <div key={p.id} className="list-row">
                <div className="avatar">
                  <Icon name={p.method === 'cash' ? 'cash' : p.method === 'jar' ? 'jar' : p.method === 'offset' ? 'coin' : 'card'} />
                </div>
                <div className="grow truncate" style={{ fontWeight: 650 }}>
                  {p.donor === 'known' || p.donor === 'hidden' ? (p.name ?? 'Анонімно') : 'Анонімно'}
                  {p.donor === 'hidden' && <span className="small faint"> · прихований</span>}
                </div>
                <strong className="num">{formatUah(p.amount)}</strong>
              </div>
            ))}
          </div>
        </motion.section>
      )}

      <motion.div variants={listItem}>
        <ConfirmButton
          block
          variant={f.status === 'completed' ? 'secondary' : 'danger'}
          label={f.status === 'completed' ? 'Відновити збір' : 'Завершити збір'}
          confirmLabel={f.status === 'completed' ? 'Відновити? Натисніть ще раз' : 'Завершити? Натисніть ще раз'}
          loading={busy}
          onConfirm={toggleStatus}
        />
      </motion.div>

      {/* Ярлик до видалення: сам процес (рівні, кошик, підтвердження назви) - у налаштуваннях збору. */}
      <motion.div variants={listItem}>
        <Button
          block
          variant="ghost"
          onClick={() => {
            goTo('settings')
            window.setTimeout(() => document.getElementById('delete-title')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 250)
          }}
        >
          <Icon name="trash" size={18} /> Видалити збір…
        </Button>
      </motion.div>

      <AddPaymentSheet open={addPayment} onClose={() => setAddPayment(false)} f={f} onDone={() => undefined} />
      <AddExpenseSheet open={addExpense} onClose={() => setAddExpense(false)} f={f} onDone={() => undefined} />
    </motion.div>
  )
}

export function ManagePage({ fid }: { fid: string }) {
  const { user, ready } = useAuth()
  const toast = useToast()
  const doc = useLiveDoc<FundraiserDoc>(user ? `fundraisers/${fid}` : null)
  const [params, setParams] = useSearchParams()
  const requested = (TAB_IDS.includes(params.get('tab') as TabId) ? params.get('tab') : 'overview') as TabId
  // Вкладки внесків, витрат і планів у спільному зборі недоступні (розділ 21).
  const tab: TabId = doc.data?.shared && !SHARED_TABS.includes(requested) ? 'overview' : requested
  useDocumentTitle(doc.data?.title)

  const setTab = (next: TabId) => setParams(next === 'overview' ? {} : { tab: next }, { replace: true })

  if (!ready || (user && doc.loading)) {
    return (
      <>
        <TopBar back="/" title="Керування збором" />
        <Page nav={false}>
          <PageSkeleton />
        </Page>
      </>
    )
  }
  if (!user) {
    return (
      <>
        <TopBar back="/" title="Керування збором" />
        <Page nav={false}>
          <Empty icon="lock" title="Потрібен вхід" text="Увійдіть в акаунт, яким створено цей збір." action={<Link to={`/login?next=/${fid}/manage`} className="btn">Увійти</Link>} />
        </Page>
      </>
    )
  }
  const f = doc.data
  if (!f) {
    return (
      <>
        <TopBar back="/" title="Керування збором" />
        <Page nav={false}>
          <Empty icon="shield" title="Немає доступу" text="Цей збір створено іншим акаунтом, або його не існує." action={<Link to={`/${fid}`} className="btn btn-secondary">Відкрити сторінку збору</Link>} />
        </Page>
      </>
    )
  }

  if (f.status === 'deleted') return <TrashedFundraiser f={f} />

  return (
    <>
      <TopBar
        back={`/${fid}`}
        title={f.title}
        right={
          <IconButton label="Поділитись" onClick={() => void shareLink(linkFor(fid), f.title).then((r) => r === 'copied' && toast.show('Посилання скопійовано', 'success'))}>
            <Icon name="share" />
          </IconButton>
        }
      />
      <Page nav={false}>
        <div className="stack-lg">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {f.status === 'completed' && <Chip tone="success">Завершено</Chip>}
            {f.status === 'blocked' && <Chip tone="danger">Заблоковано адміністратором</Chip>}
          </div>
          {f.status === 'blocked' && <Banner tone="danger">Цей збір заблоковано адміністратором додатку. Зміни неможливі.</Banner>}

          <Tabs
            id="manage"
            value={tab}
            onChange={setTab}
            options={([
              { value: 'overview', label: 'Огляд' },
              { value: 'payments', label: 'Внески', badge: f.pending > 0 ? f.pending : undefined },
              { value: 'expenses', label: 'Витрати' },
              { value: 'plans', label: 'Плани' },
              { value: 'people', label: 'Учасники' },
              { value: 'settings', label: 'Налаштування' },
              { value: 'journal', label: 'Журнал' },
            ] satisfies { value: TabId; label: string; badge?: number | undefined }[]).filter((option) => !f.shared || SHARED_TABS.includes(option.value))}
          />

          <div key={tab}>
            {tab === 'overview' && <Overview f={f} goTo={setTab} />}
            {tab === 'payments' && <PaymentsTab f={f} uid={user.uid} />}
            {tab === 'expenses' && <ExpensesTab f={f} uid={user.uid} />}
            {tab === 'plans' && <PlansTab f={f} />}
            {tab === 'people' && <PeopleTab f={f} uid={user.uid} />}
            {tab === 'settings' && <SettingsTab f={f} />}
            {tab === 'journal' && <JournalTab f={f} uid={user.uid} />}
          </div>
        </div>
      </Page>
    </>
  )
}
