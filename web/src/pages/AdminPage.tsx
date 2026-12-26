import { orderBy, where } from 'firebase/firestore'
import { useState } from 'react'
import { Link } from 'react-router'
import { isId, type ReportDoc } from '@zbyraika/shared'
import { api } from '../api'
import { formatDateTime } from '../lib/format'
import { usePagedList } from '../lib/useDoc'
import { useAuth } from '../state/AuthContext'
import { useToast } from '../state/ToastContext'
import { Button, ConfirmButton } from '../ui/Button'
import { Empty, Skeleton } from '../ui/Feedback'
import { Icon } from '../ui/Icon'
import { TextField } from '../ui/Inputs'
import { Page, TopBar } from '../ui/Layout'
import { AdminCleanup } from './AdminCleanup'

/** Панель головного адміна додатку: скарги, блокування зборів і акаунтів. */
export function AdminPage() {
  const { isAdmin, ready } = useAuth()
  const toast = useToast()
  const reports = usePagedList<ReportDoc>(isAdmin ? 'reports' : null, [where('resolved', '==', false), orderBy('createdAt', 'desc')], 'open')
  const [uid, setUid] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  if (!ready) return null
  if (!isAdmin) {
    return (
      <>
        <TopBar back="/" title="Адміністрування" />
        <Page nav={false}>
          <Empty icon="shield" title="Немає доступу" text="Ця сторінка лише для адміністратора додатку." />
        </Page>
      </>
    )
  }

  const run = (id: string, action: () => Promise<unknown>, message: string) => {
    setBusy(id)
    action()
      .then(() => {
        toast.show(message, 'success')
        reports.reload()
      })
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  return (
    <>
      <TopBar back="/me" title="Адміністрування" />
      <Page nav={false}>
        <div className="stack-lg">
          <Link to="/admin/users" className="card row-between" style={{ color: 'inherit' }}>
            <div className="row" style={{ gap: 12 }}>
              <div className="avatar">
                <Icon name="users" />
              </div>
              <div>
                <div style={{ fontWeight: 700 }}>Користувачі</div>
                <div className="small muted">Список, статистика використання, блокування й завершення сесій</div>
              </div>
            </div>
            <Icon name="chevron-right" className="faint" />
          </Link>

          <section className="stack">
            <h2>Скарги</h2>
            {reports.loading ? (
              <Skeleton height={96} radius={20} />
            ) : reports.items.length === 0 ? (
              <div className="card">
                <Empty icon="check" title="Нерозглянутих скарг немає" />
              </div>
            ) : (
              reports.items.map((r) => (
                <div key={r.id} className="card stack">
                  <div className="row-between">
                    <Link to={`/${r.targetId}`} style={{ fontWeight: 700 }}>
                      {r.targetId}
                    </Link>
                    <span className="small muted">{formatDateTime(r.createdAt)}</span>
                  </div>
                  <p style={{ whiteSpace: 'pre-wrap' }}>{r.reason}</p>
                  <div className="row" style={{ flexWrap: 'wrap' }}>
                    {isId(r.targetId, 'fundraiser') && (
                      <ConfirmButton size="sm" label="Заблокувати збір" loading={busy === `b${r.id}`} onConfirm={() => run(`b${r.id}`, () => api.adminBlockFundraiser({ fid: r.targetId, blocked: true, reason: r.reason.slice(0, 200) }), 'Збір заблоковано')} />
                    )}
                    <Button size="sm" variant="secondary" loading={busy === r.id} onClick={() => run(r.id, () => api.adminResolveReport({ rid: r.id }), 'Скаргу розглянуто')}>
                      Розглянуто
                    </Button>
                  </div>
                </div>
              ))
            )}
          </section>

          <AdminCleanup />

          <section className="card stack">
            <h2>Блокування акаунта</h2>
            <p className="muted small">Повністю вимикає вхід, відкликає сесії й блокує збори користувача. Видалення акаунтів не передбачено.</p>
            <TextField label="UID користувача" value={uid} onChange={(event) => setUid(event.target.value)} placeholder="Із розділу Authentication у консолі Firebase" autoCapitalize="off" />
            <div className="row">
              <ConfirmButton className="grow" label="Заблокувати" loading={busy === 'user-block'} disabled={!uid.trim()} onConfirm={() => run('user-block', () => api.adminBlockUser({ uid: uid.trim(), blocked: true }), 'Акаунт заблоковано')} />
              <Button className="grow" variant="secondary" loading={busy === 'user-unblock'} disabled={!uid.trim()} onClick={() => run('user-unblock', () => api.adminBlockUser({ uid: uid.trim(), blocked: false }), 'Акаунт розблоковано')}>
                Розблокувати
              </Button>
            </div>
          </section>
        </div>
      </Page>
    </>
  )
}
