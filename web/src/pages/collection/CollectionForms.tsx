import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import type { CollectionDoc } from '@zbyraika/shared'
import { api } from '../../api'
import { VERIFY_HINT } from '../../i18n/uk'
import { extractCode } from '../../lib/codes'
import { linkFor, shareLink } from '../../lib/share'
import { useLiveDoc } from '../../lib/useDoc'
import { useDocumentTitle } from '../../lib/useNow'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton, IconButton } from '../../ui/Button'
import { Banner, Empty, PageSkeleton } from '../../ui/Feedback'
import { EmbedBlock } from '../../ui/EmbedBlock'
import { Icon } from '../../ui/Icon'
import { Switch, TextArea, TextField } from '../../ui/Inputs'
import { Page, TopBar } from '../../ui/Layout'
import { JarsPanel } from '../manage/JarControls'
import { BankInbox } from './BankInbox'

export function NewCollectionPage() {
  const { user, ready, verified } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [showSum, setShowSum] = useState(true)
  const [busy, setBusy] = useState(false)

  if (ready && !user) {
    return (
      <>
        <TopBar back="/" title="Нова колекція" />
        <Page nav={false}>
          <Empty icon="lock" title="Спершу увійдіть" action={<Link to="/login?next=/new-collection" className="btn">Увійти</Link>} />
        </Page>
      </>
    )
  }

  return (
    <>
      <TopBar back="/" title="Нова колекція" />
      <Page nav={false}>
        <div className="stack-lg">
          <p className="muted">Колекція обʼєднує кілька зборів (навіть різних авторів) на одній сторінці. За бажанням показує спільну суму.</p>
          {!verified && <Banner tone="warning">{VERIFY_HINT}</Banner>}
          <TextField label="Назва" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} autoFocus placeholder="Наприклад, «Допомога будинку»" />
          <TextArea label="Опис (необовʼязково)" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={4000} />
          <Switch checked={showSum} onChange={setShowSum} label="Показувати спільну суму" description="Додається сума лише тих зборів, які показують її публічно" />
          <Button
            block
            loading={busy}
            disabled={!title.trim() || !verified}
            onClick={() => {
              setBusy(true)
              api
                .collectionCreate({ title: title.trim(), description: description.trim(), showCombinedSum: showSum })
                .then(({ cid }) => navigate(`/${cid}/manage`, { replace: true }))
                .catch(toast.error)
                .finally(() => setBusy(false))
            }}
          >
            Створити колекцію
          </Button>
        </div>
      </Page>
    </>
  )
}

export function ManageCollectionPage({ cid }: { cid: string }) {
  const { user, ready } = useAuth()
  const toast = useToast()
  const doc = useLiveDoc<CollectionDoc>(user ? `collections/${cid}` : null)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [coverUrl, setCoverUrl] = useState('')
  const [showSum, setShowSum] = useState(false)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const c = doc.data
  useDocumentTitle(c?.title)

  useEffect(() => {
    if (!c) return
    setTitle(c.title)
    setDescription(c.description)
    setCoverUrl(c.coverUrl ?? '')
    setShowSum(c.showCombinedSum)
    // Форму ініціалізуємо один раз на колекцію, а не на кожне оновлення документа.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c?.id])

  if (!ready || (user && doc.loading)) {
    return (
      <>
        <TopBar back="/" title="Керування колекцією" />
        <Page nav={false}>
          <PageSkeleton />
        </Page>
      </>
    )
  }
  if (!user) {
    return (
      <>
        <TopBar back="/" title="Керування колекцією" />
        <Page nav={false}>
          <Empty icon="lock" title="Потрібен вхід" action={<Link to={`/login?next=/${cid}/manage`} className="btn">Увійти</Link>} />
        </Page>
      </>
    )
  }
  if (!c) {
    return (
      <>
        <TopBar back="/" title="Керування колекцією" />
        <Page nav={false}>
          <Empty icon="shield" title="Немає доступу" text="Цю колекцію створено іншим акаунтом, або її не існує." />
        </Page>
      </>
    )
  }

  const coverInvalid = coverUrl.trim() !== '' && !/^https:\/\/\S+$/i.test(coverUrl.trim())
  const addByCode = () => {
    const id = extractCode(code)
    if (!id || !id.startsWith('0')) {
      toast.show('Це не схоже на код збору. Він починається з цифри 0', 'error')
      return
    }
    setBusy('add')
    api
      .collectionMembers({ cid, add: [id] })
      .then((r) => {
        toast.show(r.added.length ? 'Збір додано' : 'Цей збір уже в колекції', r.added.length ? 'success' : 'info')
        setCode('')
      })
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  return (
    <>
      <TopBar
        back={`/${cid}`}
        title={c.title}
        right={
          <IconButton label="Поділитись" onClick={() => void shareLink(linkFor(cid), c.title).then((r) => r === 'copied' && toast.show('Посилання скопійовано', 'success'))}>
            <Icon name="share" />
          </IconButton>
        }
      />
      <Page nav={false}>
        <div className="stack-lg">
          <section className="card stack-lg">
            <h2>Збори в колекції</h2>
            {c.fundraiserIds.length === 0 ? (
              <p className="muted small">Поки порожньо. Вставте код або посилання на збір (свій чи чужий).</p>
            ) : (
              <div className="list">
                {c.fundraiserIds.map((id) => (
                  <div key={id} className="row-between" style={{ padding: '10px 0' }}>
                    <Link to={`/${id}`} className="grow truncate" style={{ color: 'inherit', fontWeight: 650 }}>
                      {c.cards[id]?.title || id}
                    </Link>
                    <ConfirmButton
                      size="sm"
                      label={<Icon name="trash" size={18} />}
                      confirmLabel="Точно?"
                      aria-label="Прибрати з колекції"
                      onConfirm={() =>
                        void api
                          .collectionMembers({ cid, remove: [id] })
                          .then(() => toast.show('Прибрано з колекції'))
                          .catch(toast.error)
                      }
                    />
                  </div>
                ))}
              </div>
            )}
            <div className="row">
              <div className="grow">
                <TextField aria-label="Код або посилання на збір" placeholder="Код або посилання на збір" value={code} onChange={(event) => setCode(event.target.value)} autoCapitalize="off" autoCorrect="off" />
              </div>
              <Button loading={busy === 'add'} disabled={!code.trim()} onClick={addByCode}>
                Додати
              </Button>
            </div>
            <p className="field-hint">У колекції видно лише те, що сам збір показує публічно. Згода власника збору не потрібна.</p>
          </section>

          <section className="card stack-lg">
            <JarsPanel target={{ kind: 'collection', id: cid, jars: c.jars ?? [] }} />
            <p className="field-hint">Колекція з банкою складається лише з ваших зборів. Банка не може бути підключена вдруге: ні до збору, ні до іншої колекції.</p>
          </section>

          <BankInbox c={c} uid={user.uid} />

          <section className="card stack-lg">
            <h2>Вбудувати на сайт</h2>
            <EmbedBlock target={cid} title={c.title} />
          </section>

          <section className="card stack-lg">
            <h2>Налаштування</h2>
            <TextField label="Назва" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} />
            <TextArea label="Опис" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={4000} />
            <TextField label="Обкладинка (посилання на фото)" value={coverUrl} onChange={(event) => setCoverUrl(event.target.value)} error={coverInvalid ? 'Потрібне посилання, що починається з https://' : null} placeholder="https://" inputMode="url" />
            <Switch checked={showSum} onChange={setShowSum} label="Показувати спільну суму" description="Лише збори, що показують зібране публічно" />
            <Button
              loading={busy === 'save'}
              disabled={!title.trim() || coverInvalid}
              onClick={() => {
                setBusy('save')
                api
                  .collectionUpdate({ cid, patch: { title: title.trim(), description: description.trim(), coverUrl: coverUrl.trim() || null, showCombinedSum: showSum } })
                  .then(() => toast.show('Збережено', 'success'))
                  .catch(toast.error)
                  .finally(() => setBusy(null))
              }}
            >
              Зберегти
            </Button>
          </section>
        </div>
      </Page>
    </>
  )
}
