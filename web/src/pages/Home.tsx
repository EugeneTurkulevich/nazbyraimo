import { motion } from 'motion/react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { orderBy, where } from 'firebase/firestore'
import { progressAmount, type CollectionDoc, type FundraiserDoc } from '@zbyraika/shared'
import { VERIFY_HINT } from '../i18n/uk'
import { extractCode } from '../lib/codes'
import { usePagedList } from '../lib/useDoc'
import { useAuth } from '../state/AuthContext'
import { useToast } from '../state/ToastContext'
import { Button } from '../ui/Button'
import { Banner, Empty, Skeleton } from '../ui/Feedback'
import { FundraiserCard } from '../ui/FundraiserCard'
import { Icon } from '../ui/Icon'
import { TextField } from '../ui/Inputs'
import { BottomNav, Page, listContainer, listItem } from '../ui/Layout'
import { TrashList } from './manage/Trash'
import { MyMemberships } from './MyMemberships'
import { SocietiesSection } from './societies/SocietiesSection'

function OpenByCode() {
  const navigate = useNavigate()
  const toast = useToast()
  const [value, setValue] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const code = extractCode(value)
    if (!code) {
      toast.show('Не схоже на код або посилання', 'error')
      return
    }
    navigate(`/${code}`)
  }
  return (
    <form className="card stack" onSubmit={submit}>
      <div className="row">
        <Icon name="link" />
        <h3>Є код або посилання?</h3>
      </div>
      <div className="row">
        <div className="grow">
          <TextField aria-label="Код або посилання" placeholder="Вставте код збору чи чека" value={value} onChange={(event) => setValue(event.target.value)} autoCapitalize="off" autoCorrect="off" />
        </div>
        <Button type="submit" variant="secondary" disabled={!value.trim()}>
          Відкрити
        </Button>
      </div>
    </form>
  )
}

function Landing() {
  const features = [
    { icon: 'wallet', title: 'Внески без плутанини', text: 'Готівка, картка чи банка monobank: усе в одному обліку.' },
    { icon: 'chart', title: 'Прозорий прогрес', text: 'Ціль, динаміка за датами, хто скільки вніс і на що пішли гроші.' },
    { icon: 'bell', title: 'Сповіщення в Telegram', text: 'Нове поповнення одразу зʼявляється у вашій групі.' },
  ] as const
  return (
    <div className="stack-lg">
      <motion.div className="hero" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}>
        <motion.img src="/favicon.svg" alt="" width={64} height={64} initial={{ scale: 0.5, rotate: -14 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 240, damping: 14, delay: 0.15 }} style={{ borderRadius: 18, marginBottom: 14 }} />
        <h1 style={{ color: '#fff', fontSize: 30 }}>Збирайка</h1>
        <p style={{ marginTop: 8, opacity: 0.92, fontSize: 17 }}>Організуйте збір коштів і відстежуйте прогрес, внески та витрати. Для сусідів, колег, класу чи друзів.</p>
        <div style={{ marginTop: 18 }}>
          <Link to="/login" className="btn btn-block" style={{ background: '#fff', color: '#2f4fd8' }}>
            Почати
          </Link>
        </div>
      </motion.div>
      <motion.div className="stack" variants={listContainer} initial="hidden" animate="show">
        {features.map((feature) => (
          <motion.div key={feature.title} variants={listItem} className="card row" style={{ alignItems: 'flex-start' }}>
            <div className="avatar">
              <Icon name={feature.icon} />
            </div>
            <div>
              <h3>{feature.title}</h3>
              <p className="muted small">{feature.text}</p>
            </div>
          </motion.div>
        ))}
      </motion.div>
      <OpenByCode />
    </div>
  )
}

function Dashboard({ uid, name }: { uid: string; name: string }) {
  const { verified, sendVerification, reloadUser } = useAuth()
  const toast = useToast()
  const allFunds = usePagedList<FundraiserDoc>('fundraisers', [where('ownerUid', '==', uid), orderBy('createdAt', 'desc')], uid)
  // Видалені збори (кошик) показуємо окремо від діючих.
  const funds = { ...allFunds, items: allFunds.items.filter((f) => f.status !== 'deleted') }
  const trashed = allFunds.items.filter((f) => f.status === 'deleted')
  const collections = usePagedList<CollectionDoc>('collections', [where('ownerUid', '==', uid), orderBy('createdAt', 'desc')], uid)

  return (
    <div className="stack-lg">
      <div>
        <p className="muted">Вітаємо,</p>
        <h1>{name}</h1>
      </div>

      {!verified && (
        <Banner tone="warning" icon="alert">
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

      <section className="stack" aria-labelledby="my-funds">
        <div className="row-between">
          <h2 id="my-funds">Мої збори</h2>
          {funds.items.length > 0 && (
            <Link to="/new" className="small" style={{ fontWeight: 700 }}>
              + Новий
            </Link>
          )}
        </div>
        {funds.loading ? (
          <>
            <Skeleton height={104} radius={20} />
            <Skeleton height={104} radius={20} />
          </>
        ) : funds.items.length === 0 ? (
          <div className="card">
            <Empty icon="sparkles" title="Створіть перший збір" text="Це займе хвилину: назва, ціль, і можна ділитись посиланням." action={<Link to="/new" className="btn">Створити збір</Link>} />
          </div>
        ) : (
          <motion.div className="stack" variants={listContainer} initial="hidden" animate="show">
            {funds.items.map((f) => (
              <motion.div key={f.id} variants={listItem}>
                <FundraiserCard
                  to={`/${f.id}/manage`}
                  title={f.title}
                  status={f.status}
                  collected={Math.max(0, progressAmount(f))}
                  target={f.target.amount}
                  coverUrl={f.coverUrl}
                  subtitle={f.audience ? f.audience.label : undefined}
                  badge={f.pending > 0 ? f.pending : undefined}
                />
              </motion.div>
            ))}
            {funds.hasMore && (
              <Button variant="secondary" loading={funds.loadingMore} onClick={funds.loadMore}>
                Показати ще
              </Button>
            )}
          </motion.div>
        )}
      </section>

      <section className="stack" aria-labelledby="my-collections">
        <div className="row-between">
          <h2 id="my-collections">Колекції</h2>
          <Link to="/new-collection" className="small" style={{ fontWeight: 700 }}>
            + Нова
          </Link>
        </div>
        {collections.loading ? (
          <Skeleton height={64} radius={20} />
        ) : collections.items.length === 0 ? (
          <p className="muted small">Колекція обʼєднує кілька зборів (навіть різних авторів) на одній сторінці зі спільною сумою.</p>
        ) : (
          <div className="card card-flush list">
            {collections.items.map((c) => (
              <Link key={c.id} to={`/${c.id}/manage`} className="list-row" style={{ color: 'inherit' }}>
                <div className="avatar">
                  <Icon name="list" />
                </div>
                <div className="grow">
                  <div className="truncate" style={{ fontWeight: 650 }}>{c.title}</div>
                  <div className="small muted">Зборів: {c.fundraiserIds.length}</div>
                </div>
                <Icon name="chevron-right" className="faint" />
              </Link>
            ))}
          </div>
        )}
      </section>

      <SocietiesSection uid={uid} />

      <TrashList funds={trashed} onChanged={allFunds.reload} />

      <MyMemberships uid={uid} />

      <OpenByCode />
    </div>
  )
}

export function HomePage() {
  const { user, ready } = useAuth()
  return (
    <>
      <Page>
        {!ready ? (
          <div className="stack-lg">
            <Skeleton height={200} radius={20} />
            <Skeleton height={90} radius={20} />
          </div>
        ) : user ? (
          <Dashboard uid={user.uid} name={user.displayName ?? user.email?.split('@')[0] ?? 'друже'} />
        ) : (
          <Landing />
        )}
      </Page>
      <BottomNav />
    </>
  )
}
