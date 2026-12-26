import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { ACTION_LABELS, formatUah, sumFundraisers, type AdminAction, type AdminUserDetail, type AdminUserFundraiser } from '@zbyraika/shared'
import { api } from '../../api'
import { copyText } from '../../lib/share'
import { formatDate, formatDateTime, initials, plural } from '../../lib/format'
import { useDocumentTitle } from '../../lib/useNow'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { Banner, Chip, Empty, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { Switch } from '../../ui/Inputs'
import { Page, TopBar } from '../../ui/Layout'
import { UserBadges, userLabel } from './AdminUsers'

const PROVIDERS: Record<string, string> = { password: 'email і пароль', 'google.com': 'Google', phone: 'телефон', anonymous: 'анонімно' }
const STATUS: Record<AdminUserFundraiser['status'], { label: string; tone: 'info' | 'success' | 'danger' | 'neutral' }> = {
  active: { label: 'триває', tone: 'info' },
  completed: { label: 'завершено', tone: 'success' },
  blocked: { label: 'заблоковано', tone: 'danger' },
  deleted: { label: 'у кошику', tone: 'neutral' },
}
const LOG_LABELS: Record<AdminAction, string> = {
  'user.block': 'Акаунт заблоковано',
  'user.unblock': 'Акаунт розблоковано',
  'user.signout': 'Завершено всі сесії',
}

function Stat({ label, value, hint, wide }: { label: string; value: string | number; hint?: string; wide?: boolean }) {
  return (
    <div className="stat" style={wide ? { gridColumn: '1 / -1' } : undefined}>
      <div className="stat-label">{label}</div>
      <div className="stat-value num">{value}</div>
      {hint && <div className="small muted">{hint}</div>}
    </div>
  )
}

/**
 * Картка користувача для адміністратора додатку: акаунт, статистика використання, збори й керування (блокування,
 * завершення сесій, блокування окремих зборів). Склад товариств і збори, де людина учасник, не розкриваються: лише кількість.
 */
export function AdminUserPage() {
  const { uid = '' } = useParams()
  const { isAdmin, ready, user: me } = useAuth()
  const toast = useToast()
  const [detail, setDetail] = useState<AdminUserDetail | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [withFunds, setWithFunds] = useState(true)
  useDocumentTitle(detail ? userLabel(detail.user) : null)

  const load = useCallback(() => {
    api
      .adminUserDetail({ uid })
      .then((result) => {
        setDetail(result)
        setFailed(false)
      })
      .catch((error: Error) => {
        setFailed(true)
        toast.error(error)
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid])

  useEffect(() => {
    if (isAdmin) load()
  }, [isAdmin, load])

  const run = (key: string, action: () => Promise<unknown>, message: string) => {
    setBusy(key)
    action()
      .then(() => {
        toast.show(message, 'success')
        load()
      })
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  if (!ready) return null
  if (!isAdmin) {
    return (
      <>
        <TopBar back="/" title="Користувач" />
        <Page nav={false}>
          <Empty icon="shield" title="Немає доступу" text="Ця сторінка лише для адміністратора додатку." />
        </Page>
      </>
    )
  }

  if (failed && !detail) {
    return (
      <>
        <TopBar back="/admin/users" title="Користувач" />
        <Page nav={false}>
          <Empty icon="search" title="Користувача не знайдено" text="Такого акаунта немає." action={<Link to="/admin/users" className="btn btn-secondary">До списку</Link>} />
        </Page>
      </>
    )
  }

  if (!detail) {
    return (
      <>
        <TopBar back="/admin/users" title="Користувач" />
        <Page nav={false}>
          <div className="stack-lg">
            <Skeleton height={140} radius={20} />
            <Skeleton height={200} radius={20} />
          </div>
        </Page>
      </>
    )
  }

  const { user, counts } = detail
  const sums = sumFundraisers(detail.fundraisers)
  const partial = detail.fundraisers.length < counts.fundraisers
  const protectedAccount = user.admin || user.uid === me?.uid
  const actions = Object.entries(detail.actions).sort((a, b) => b[1] - a[1])

  return (
    <>
      <TopBar back="/admin/users" title="Користувач" />
      <Page nav={false}>
        <div className="stack-lg">
          <section className="card stack">
            <div className="row" style={{ gap: 12 }}>
              <div className="avatar">{initials(userLabel(user))}</div>
              <div className="grow" style={{ minWidth: 0 }}>
                <h1 className="truncate">{userLabel(user)}</h1>
                {user.email && <div className="small muted truncate">{user.email}</div>}
              </div>
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <UserBadges user={user} />
              {detail.nick && <Chip>нік: {detail.nick}</Chip>}
              {user.providers.map((provider) => (
                <Chip key={provider}>{PROVIDERS[provider] ?? provider}</Chip>
              ))}
            </div>
            <dl className="small" style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px' }}>
              <dt className="muted">Реєстрація</dt>
              <dd style={{ margin: 0 }}>{user.createdAt ? formatDateTime(user.createdAt) : '-'}</dd>
              <dt className="muted">Останній вхід</dt>
              <dd style={{ margin: 0 }}>{user.lastSignInAt ? formatDateTime(user.lastSignInAt) : '-'}</dd>
              <dt className="muted">Остання активність</dt>
              <dd style={{ margin: 0 }}>{user.lastSeenAt ? formatDateTime(user.lastSeenAt) : '-'}</dd>
              <dt className="muted">UID</dt>
              <dd style={{ margin: 0, wordBreak: 'break-all' }}>
                <button type="button" className="link-button" onClick={() => void copyText(user.uid).then((ok) => toast.show(ok ? 'UID скопійовано' : 'Не вдалося скопіювати', ok ? 'success' : 'error'))}>
                  {user.uid} <Icon name="copy" size={14} />
                </button>
              </dd>
            </dl>
          </section>

          <section className="stack" aria-labelledby="usage">
            <h2 id="usage">Використання</h2>
            <div className="stat-grid">
              <Stat label="Зборів" value={counts.fundraisers} hint={partial ? `суми - за останніми ${detail.fundraisers.length}` : undefined} />
              <Stat label="Зібрано" value={formatUah(sums.collected)} hint={`витрачено ${formatUah(sums.spent)}`} />
              <Stat label="Внесків" value={sums.payments} hint={sums.pending > 0 ? `нерозібраних: ${sums.pending}` : undefined} />
              <Stat label="Витрат" value={sums.expenses} />
              <Stat label="Колекцій" value={counts.collections} />
              <Stat label="Товариств" value={counts.societies} hint="склад не показується" />
              <Stat label="Де я учасник" value={counts.memberships} hint="збори не показуються" />
              <Stat label="Внесків на кілька зборів" value={counts.contributions} />
              <Stat label="Списків людей" value={counts.peopleLists} />
              <Stat label="Скарг подано" value={counts.reportsFiled} />
            </div>
            <div className="card stack" style={{ gap: 6 }}>
              <h3>Дії за останню добу</h3>
              {actions.length === 0 ? (
                <p className="muted small">Дій, що рахуються лімітами, не було.</p>
              ) : (
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {actions.map(([name, count]) => (
                    <li key={name} className="small">
                      {ACTION_LABELS[name] ?? name}: <strong className="num">{count}</strong>
                    </li>
                  ))}
                </ul>
              )}
              <p className="field-hint">Береться з лічильників обмежень частоти; це не повний журнал усіх відкриттів.</p>
            </div>
          </section>

          <section className="card stack" aria-labelledby="manage">
            <h2 id="manage">Керування</h2>
            {protectedAccount && <Banner tone="info">{user.uid === me?.uid ? 'Це ваш акаунт: заблокувати його не можна.' : 'Адміністратора заблокувати не можна: спершу позбавте його прав (npm run admin:grant -- email --revoke).'}</Banner>}
            <Switch
              checked={withFunds}
              onChange={setWithFunds}
              label={user.disabled ? 'Розблокувати разом із зборами' : 'Заблокувати разом із зборами'}
              description={user.disabled ? 'Збори, заблоковані разом з акаунтом, повернуться до роботи.' : 'Збори стають недоступними, опитування банок зупиняється.'}
            />
            {user.disabled ? (
              <Button block loading={busy === 'unblock'} onClick={() => run('unblock', () => api.adminBlockUser({ uid: user.uid, blocked: false, blockFundraisers: withFunds }), 'Акаунт розблоковано')}>
                Розблокувати акаунт
              </Button>
            ) : (
              <ConfirmButton block label="Заблокувати акаунт" disabled={protectedAccount} loading={busy === 'block'} onConfirm={() => run('block', () => api.adminBlockUser({ uid: user.uid, blocked: true, blockFundraisers: withFunds }), 'Акаунт заблоковано')} />
            )}
            <ConfirmButton block variant="secondary" label="Вийти з усіх пристроїв" confirmLabel="Точно завершити сесії? Натисніть ще раз" loading={busy === 'signout'} onConfirm={() => run('signout', () => api.adminUserSignOut({ uid: user.uid }), 'Усі сесії завершено')} />
            <p className="field-hint">Блокування вимикає вхід і відкликає сесії. Видалення акаунтів не передбачено. Кожна дія записується в історію нижче.</p>
          </section>

          <section className="stack" aria-labelledby="funds">
            <h2 id="funds">Збори ({counts.fundraisers})</h2>
            {detail.fundraisers.length === 0 ? (
              <p className="muted small">Власних зборів немає.</p>
            ) : (
              <div className="card card-flush list">
                {detail.fundraisers.map((f) => (
                  <div key={f.id} className="list-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                    <div className="row-between" style={{ gap: 8, alignItems: 'flex-start' }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 650, overflowWrap: 'anywhere' }}>{f.title}</div>
                        <div className="small muted">
                          {formatUah(f.collected)} · {f.paymentsCount} {plural(f.paymentsCount, ['внесок', 'внески', 'внесків'])} · з {formatDate(f.createdAt)}
                        </div>
                      </div>
                      <Chip tone={STATUS[f.status].tone}>{STATUS[f.status].label}</Chip>
                    </div>
                    <div className="row" style={{ gap: 8 }}>
                      <Link to={`/${f.id}`} className="btn btn-sm btn-secondary">
                        Відкрити
                      </Link>
                      {f.status === 'blocked' ? (
                        <Button size="sm" variant="secondary" loading={busy === `f${f.id}`} onClick={() => run(`f${f.id}`, () => api.adminBlockFundraiser({ fid: f.id, blocked: false }), 'Збір розблоковано')}>
                          Розблокувати
                        </Button>
                      ) : f.status !== 'deleted' ? (
                        <ConfirmButton size="sm" label="Заблокувати" loading={busy === `f${f.id}`} onConfirm={() => run(`f${f.id}`, () => api.adminBlockFundraiser({ fid: f.id, blocked: true, reason: 'Заблоковано з картки користувача' }), 'Збір заблоковано')} />
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="stack" aria-labelledby="history">
            <h2 id="history">Історія керування</h2>
            {detail.log.length === 0 ? (
              <p className="muted small">Дій адміністратора щодо цього користувача ще не було.</p>
            ) : (
              <div className="card card-flush list">
                {detail.log.map((entry) => (
                  <div key={entry.id} className="list-row" style={{ gap: 10 }}>
                    <div className="grow">
                      <div style={{ fontWeight: 650 }}>{LOG_LABELS[entry.action] ?? entry.action}</div>
                      <div className="small muted">
                        {entry.actorName} · {formatDateTime(entry.at)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </Page>
    </>
  )
}
