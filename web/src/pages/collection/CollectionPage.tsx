import { motion } from 'motion/react'
import { Link } from 'react-router'
import type { CollectionView } from '@zbyraika/shared'
import { linkFor, shareLink } from '../../lib/share'
import { plural } from '../../lib/format'
import { useDoc } from '../../lib/useDoc'
import { useDocumentTitle } from '../../lib/useNow'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { IconButton } from '../../ui/Button'
import { Cover, Empty, PageSkeleton } from '../../ui/Feedback'
import { FundraiserCard } from '../../ui/FundraiserCard'
import { Icon } from '../../ui/Icon'
import { Page, TopBar, listContainer, listItem } from '../../ui/Layout'
import { AnimatedMoney } from '../../ui/Numbers'

export function CollectionPage({ cid }: { cid: string }) {
  const { user } = useAuth()
  const toast = useToast()
  const view = useDoc<CollectionView>(`collections/${cid}/views/public`)
  const isOwner = !!user && view.data?.ownerUid === user.uid
  useDocumentTitle(view.data?.title)

  if (view.loading) {
    return (
      <>
        <TopBar back="/" />
        <Page nav={false}>
          <PageSkeleton />
        </Page>
      </>
    )
  }
  if (!view.data) {
    return (
      <>
        <TopBar back="/" />
        <Page nav={false}>
          <Empty icon="search" title="Колекцію не знайдено" text="Перевірте посилання." action={<Link to="/" className="btn btn-secondary">На головну</Link>} />
        </Page>
      </>
    )
  }
  const c = view.data
  return (
    <>
      <TopBar
        back="/"
        right={
          <>
            <IconButton
              label="Поділитись"
              onClick={() =>
                void shareLink(linkFor(cid), c.title).then((r) => {
                  if (r === 'copied') toast.show('Посилання скопійовано', 'success')
                })
              }
            >
              <Icon name="share" />
            </IconButton>
            {isOwner && (
              <Link to={`/${cid}/manage`} className="btn btn-sm btn-secondary">
                <Icon name="settings" size={18} /> Керувати
              </Link>
            )}
          </>
        }
      />
      <Page nav={false}>
        <div className="stack-lg">
          <Cover url={c.coverUrl} title={c.title}>
            <div className="cover-title">{c.title}</div>
          </Cover>
          {c.description && <p style={{ whiteSpace: 'pre-wrap' }}>{c.description}</p>}

          {c.combinedSum !== null && (
            <motion.section className="hero" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}>
              <span className="hero-label">Разом зібрано</span>
              <div className="hero-num">
                <AnimatedMoney value={c.combinedSum} />
              </div>
              <div className="hero-sub">
                у {c.combinedCount} {plural(c.combinedCount, ['зборі', 'зборах', 'зборах'])} із {c.cards.length}
                {c.combinedCount < c.cards.length && ' (решта не показує суму публічно)'}
              </div>
            </motion.section>
          )}

          {c.jars && c.jars.length > 0 && (
            <section className="card stack">
              <h2>Поповнити банку</h2>
              <div className="stack" style={{ gap: 8 }}>
                {c.jars.map((jar) => (
                  <a key={jar.url} className="btn" href={jar.url} target="_blank" rel="noopener noreferrer">
                    <Icon name="jar" size={20} /> {jar.title}
                  </a>
                ))}
              </div>
            </section>
          )}

          {c.cards.length === 0 ? (
            <Empty icon="list" title="У колекції ще немає зборів" text={isOwner ? 'Додайте збори за їхніми кодами в налаштуваннях колекції.' : undefined} />
          ) : (
            <motion.div className="stack" variants={listContainer} initial="hidden" animate="show">
              {c.cards.map((card) => (
                <motion.div key={card.id} variants={listItem}>
                  <FundraiserCard to={`/${card.id}`} title={card.title} status={card.status} collected={card.collected} target={card.target} coverUrl={card.coverUrl} />
                </motion.div>
              ))}
            </motion.div>
          )}
        </div>
      </Page>
    </>
  )
}
