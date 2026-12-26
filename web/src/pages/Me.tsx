import { Link, useNavigate } from 'react-router'
import { initials } from '../lib/format'
import { VERIFY_HINT } from '../i18n/uk'
import { useAuth } from '../state/AuthContext'
import { useToast } from '../state/ToastContext'
import { Button } from '../ui/Button'
import { Banner, Empty, Skeleton } from '../ui/Feedback'
import { Icon } from '../ui/Icon'
import { BottomNav, Page, TopBar } from '../ui/Layout'
import { MyMemberships } from './MyMemberships'
import { NickCard } from './societies/nick'

export function MePage() {
  const { user, ready, isAdmin, verified, signOut, sendVerification, reloadUser } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()

  if (ready && !user) {
    return (
      <>
        <TopBar title="Профіль" />
        <Page>
          <Empty icon="user" title="Ви не увійшли" text="Увійдіть, щоб створювати збори й бачити свої участі." action={<Link to="/login?next=/me" className="btn">Увійти</Link>} />
        </Page>
        <BottomNav />
      </>
    )
  }

  const name = user?.displayName ?? user?.email?.split('@')[0] ?? ''
  return (
    <>
      <TopBar title="Профіль" />
      <Page>
        <div className="stack-lg">
          <div className="card row">
            <div className="avatar" style={{ width: 56, height: 56, borderRadius: 20, fontSize: 20 }}>{initials(name)}</div>
            <div className="grow" style={{ minWidth: 0 }}>
              <h2 className="truncate">{name}</h2>
              <div className="small muted truncate">{user?.email}</div>
            </div>
          </div>

          {!verified && (
            <Banner tone="warning">
              <div className="stack" style={{ gap: 10 }}>
                <span>{VERIFY_HINT}</span>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <Button size="sm" variant="secondary" onClick={() => void sendVerification().then(() => toast.show('Лист надіслано', 'success')).catch(toast.error)}>
                    Надіслати ще раз
                  </Button>
                  <Button size="sm" onClick={() => void reloadUser().then(() => toast.show('Оновлено')).catch(toast.error)}>
                    Я підтвердив(ла)
                  </Button>
                </div>
              </div>
            </Banner>
          )}

          {isAdmin && (
            <Link to="/admin" className="card row" style={{ color: 'inherit' }}>
              <div className="avatar" style={{ background: 'var(--danger-soft)', color: 'var(--danger)' }}>
                <Icon name="shield" />
              </div>
              <div className="grow">
                <h3>Адміністрування</h3>
                <div className="small muted">Скарги, блокування</div>
              </div>
              <Icon name="chevron-right" className="faint" />
            </Link>
          )}

          <Link to="/lists" className="card row" style={{ color: 'inherit' }}>
            <div className="avatar">
              <Icon name="users" />
            </div>
            <div className="grow">
              <h3>Списки людей</h3>
              <div className="small muted">Один список для кількох ваших зборів</div>
            </div>
            <Icon name="chevron-right" className="faint" />
          </Link>

          {user && <NickCard uid={user.uid} fallback={name} />}

          {user && <MyMemberships uid={user.uid} />}

          <p className="small muted">Тема оформлення (світла чи темна) береться з налаштувань вашого пристрою.</p>

          <Button
            variant="secondary"
            block
            onClick={() =>
              void signOut().then(() => {
                toast.show('Ви вийшли з акаунта')
                navigate('/', { replace: true })
              })
            }
          >
            <Icon name="logout" size={20} /> Вийти
          </Button>
        </div>
      </Page>
      <BottomNav />
    </>
  )
}
