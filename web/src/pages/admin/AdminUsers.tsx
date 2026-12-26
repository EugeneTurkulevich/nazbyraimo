import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { filterUsers, lastActivityAt, sortUsers, summarizeUsers, type AdminUserCounts, type AdminUserRow, type AdminUsersPage as UsersPage, type UserFilter, type UserSort } from '@zbyraika/shared'
import { api } from '../../api'
import { formatDate, formatDateTime, initials } from '../../lib/format'
import { useNow } from '../../lib/useNow'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { Chip, Empty, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { Segmented, TextField } from '../../ui/Inputs'
import { Page, TopBar } from '../../ui/Layout'

const PAGE = 25

/** Назва для списків: імʼя, інакше email, інакше UID. */
export const userLabel = (user: Pick<AdminUserRow, 'displayName' | 'email' | 'uid'>): string => user.displayName ?? user.email ?? user.uid

export function UserBadges({ user }: { user: AdminUserRow }) {
  return (
    <>
      {user.admin && <Chip tone="info" icon="shield">адмін</Chip>}
      {user.disabled && <Chip tone="danger">заблоковано</Chip>}
      {!user.emailVerified && <Chip tone="warning">email не підтверджено</Chip>}
    </>
  )
}

function UserRow({ user, counts }: { user: AdminUserRow; counts: AdminUserCounts | undefined }) {
  const active = lastActivityAt(user)
  return (
    <Link to={`/admin/users/${user.uid}`} className="list-row" style={{ color: 'inherit', gap: 10, flexWrap: 'wrap', opacity: user.disabled ? 0.75 : 1 }}>
      <div className="avatar">{initials(userLabel(user))}</div>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="truncate" style={{ fontWeight: 650 }}>{userLabel(user)}</div>
        {user.displayName && user.email && <div className="small muted truncate">{user.email}</div>}
        <div className="small muted">
          {user.createdAt ? `З ${formatDate(user.createdAt)}` : 'Дата реєстрації невідома'}
          {active ? ` · був(ла) ${formatDateTime(active)}` : ''}
        </div>
        <div className="small muted">
          {counts ? `Зборів: ${counts.fundraisers} · товариств: ${counts.societies} · у списку «Де я учасник»: ${counts.memberships}` : 'Лічильники завантажуються…'}
        </div>
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <UserBadges user={user} />
      </div>
      <Icon name="chevron-right" className="faint" />
    </Link>
  )
}

/**
 * Користувачі для адміністратора додатку: зведення, пошук, фільтри, сортування й лічильники використання. Акаунти
 * віддає Firebase Authentication порціями до 1000; пошук і сортування робить екран, лічильники рахуються лише для видимих рядків.
 */
export function AdminUsersPage() {
  const { isAdmin, ready } = useAuth()
  const toast = useToast()
  const now = useNow(60_000)
  const [users, setUsers] = useState<AdminUserRow[] | null>(null)
  const [platform, setPlatform] = useState<UsersPage['platform']>(null)
  const [token, setToken] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [failed, setFailed] = useState(false)
  const [text, setText] = useState('')
  const [filter, setFilter] = useState<UserFilter>('all')
  const [sort, setSort] = useState<UserSort>('new')
  const [visible, setVisible] = useState(PAGE)
  const [counts, setCounts] = useState<Record<string, AdminUserCounts>>({})
  const requested = useRef(new Set<string>())

  useEffect(() => {
    if (!isAdmin) return
    let cancelled = false
    api
      .adminUserList({})
      .then((page) => {
        if (cancelled) return
        setUsers(page.users)
        setPlatform(page.platform)
        setToken(page.nextPageToken)
      })
      .catch((error: Error) => {
        if (cancelled) return
        setFailed(true)
        toast.error(error)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin])

  const list = useMemo(() => sortUsers(filterUsers(users ?? [], text, filter), sort), [users, text, filter, sort])
  const shown = list.slice(0, visible)
  const summary = useMemo(() => (users ? summarizeUsers(users, now) : null), [users, now])

  // Лічильники лише для видимих рядків, порціями до 25.
  useEffect(() => {
    const missing = shown.map((user) => user.uid).filter((uid) => !requested.current.has(uid))
    if (missing.length === 0) return
    for (const uid of missing) requested.current.add(uid)
    api
      .adminUserCounts({ uids: missing.slice(0, PAGE) })
      .then(({ counts: rows }) => setCounts((current) => ({ ...current, ...Object.fromEntries(rows.map((row) => [row.uid, row])) })))
      .catch(() => {
        // Дозволяємо повторити запит при наступному показі.
        for (const uid of missing) requested.current.delete(uid)
      })
  }, [shown])

  const more = () => {
    if (!token) return
    setLoadingMore(true)
    api
      .adminUserList({ pageToken: token })
      .then((page) => {
        setUsers((current) => [...(current ?? []), ...page.users])
        setToken(page.nextPageToken)
      })
      .catch(toast.error)
      .finally(() => setLoadingMore(false))
  }

  if (!ready) return null
  if (!isAdmin) {
    return (
      <>
        <TopBar back="/" title="Користувачі" />
        <Page nav={false}>
          <Empty icon="shield" title="Немає доступу" text="Ця сторінка лише для адміністратора додатку." />
        </Page>
      </>
    )
  }

  return (
    <>
      <TopBar back="/admin" title="Користувачі" />
      <Page nav={false}>
        <div className="stack-lg">
          {failed ? (
            <Empty icon="alert" title="Не вдалося завантажити користувачів" text="Спробуйте оновити сторінку." />
          ) : !users || !summary ? (
            <div className="stack-lg">
              <Skeleton height={120} radius={20} />
              <Skeleton height={260} radius={20} />
            </div>
          ) : (
            <>
              <section className="stack" aria-labelledby="users-summary">
                <h2 id="users-summary">Зведення</h2>
                <div className="stat-grid">
                  <div className="stat">
                    <div className="stat-label">Користувачів</div>
                    <div className="stat-value num">{summary.total}</div>
                    <div className="small muted">з підтвердженим email: {summary.verified}</div>
                  </div>
                  <div className="stat">
                    <div className="stat-label">Нових за 7 діб</div>
                    <div className="stat-value num">{summary.new7}</div>
                    <div className="small muted">за 30 діб: {summary.new30}</div>
                  </div>
                  <div className="stat">
                    <div className="stat-label">Активних за 7 діб</div>
                    <div className="stat-value num">{summary.active7}</div>
                    <div className="small muted">за 30 діб: {summary.active30}</div>
                  </div>
                  <div className="stat">
                    <div className="stat-label">Заблоковано</div>
                    <div className="stat-value num">{summary.disabled}</div>
                    <div className="small muted">адміністраторів: {summary.admins}</div>
                  </div>
                  {platform && (
                    <div className="stat" style={{ gridColumn: '1 / -1' }}>
                      <div className="stat-label">На платформі</div>
                      <div className="small" style={{ marginTop: 4 }}>
                        Зборів: <strong className="num">{platform.fundraisers}</strong> · колекцій: <strong className="num">{platform.collections}</strong> · товариств: <strong className="num">{platform.societies}</strong>
                      </div>
                    </div>
                  )}
                </div>
                <p className="field-hint">«Активний» - оновлював сесію чи входив у вказаний строк. Точної історії відкриттів застосунок не веде.</p>
              </section>

              <section className="stack" aria-labelledby="users-list">
                <h2 id="users-list">Користувачі ({list.length}{list.length !== users.length ? ` з ${users.length}` : ''})</h2>
                <TextField
                  label="Пошук"
                  placeholder="Email, імʼя чи UID"
                  value={text}
                  autoCapitalize="off"
                  onChange={(event) => {
                    setText(event.target.value)
                    setVisible(PAGE)
                  }}
                />
                <Segmented
                  label="Показати"
                  value={filter}
                  options={[
                    { value: 'all', label: 'Усі' },
                    { value: 'unverified', label: 'Без email' },
                    { value: 'disabled', label: 'Заблоковані' },
                    { value: 'admins', label: 'Адміни' },
                  ]}
                  onChange={(value) => {
                    setFilter(value)
                    setVisible(PAGE)
                  }}
                />
                <Segmented
                  label="Спершу"
                  value={sort}
                  options={[
                    { value: 'new', label: 'Нові' },
                    { value: 'active', label: 'Останні активні' },
                  ]}
                  onChange={setSort}
                />
                {list.length === 0 ? (
                  <div className="card">
                    <Empty icon="search" title="Нікого не знайдено" text="Змініть пошук чи фільтр." />
                  </div>
                ) : (
                  <div className="card card-flush list">
                    {shown.map((user) => (
                      <UserRow key={user.uid} user={user} counts={counts[user.uid]} />
                    ))}
                  </div>
                )}
                {list.length > shown.length && (
                  <Button variant="secondary" onClick={() => setVisible((current) => current + PAGE)}>
                    Показати ще ({list.length - shown.length})
                  </Button>
                )}
                {token && (
                  <Button variant="secondary" loading={loadingMore} onClick={more}>
                    Завантажити ще акаунти (завантажено {users.length})
                  </Button>
                )}
              </section>
            </>
          )}
        </div>
      </Page>
    </>
  )
}
