import { orderBy, where } from 'firebase/firestore'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { MAX_SOCIETY_SLOTS, SOCIETY_QR_MINUTES, type FundraiserDoc, type FundraiserView, type MemberDoc, type SocietyDoc, type SocietyListItem, type SocietySlot } from '@zbyraika/shared'
import { api } from '../../api'
import { initials, plural } from '../../lib/format'
import { joinUrl } from '../../lib/qr'
import { copyText, shareLink } from '../../lib/share'
import { useDoc, useLiveDoc, useLiveList, usePagedList } from '../../lib/useDoc'
import { useDocumentTitle, useNow } from '../../lib/useNow'
import { useAuth } from '../../state/AuthContext'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton, IconButton } from '../../ui/Button'
import { Chip, Empty, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { Segmented, TextArea, TextField } from '../../ui/Inputs'
import { Page, Tabs, TopBar } from '../../ui/Layout'
import { QrCode } from '../../ui/QrCode'
import { Sheet } from '../../ui/Sheet'
import { VotesPanel } from '../votes/VotesPanel'
import { BalanceTab } from './Balance'

/** Показ QR для сканування поруч. Токен коротко живе (10 хвилин) і поки екран відкритий оновлюється сам. */
function QrSheet({ open, onClose, sid, title }: { open: boolean; onClose: () => void; sid: string; title: string }) {
  const toast = useToast()
  const [qr, setQr] = useState<{ token: string; expiresAt: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const now = useNow(15_000)

  useEffect(() => {
    if (!open) {
      setQr(null)
      return
    }
    let cancelled = false
    let timer = 0
    const refresh = () => {
      api
        .societyQr({ sid })
        .then((result) => {
          if (cancelled) return
          setQr(result)
          setError(null)
          // Новий токен за хвилину до кінця дії старого: відсканований у цей момент QR не пропаде.
          timer = window.setTimeout(refresh, Math.max(10_000, result.expiresAt - Date.now() - 60_000))
        })
        .catch((e: Error) => !cancelled && setError(e.message))
    }
    refresh()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, sid])

  const url = qr ? joinUrl(window.location.origin, qr.token) : null
  const minutes = qr ? Math.min(SOCIETY_QR_MINUTES, Math.max(1, Math.ceil((qr.expiresAt - now) / 60_000))) : 0

  return (
    <Sheet open={open} onClose={onClose} title="QR для вступу">
      <div className="stack-lg" style={{ alignItems: 'center', textAlign: 'center' }}>
        <p className="muted">
          Покажіть цей екран людям поруч: їм досить навести камеру телефона або відсканувати QR у Збирайці. Кожен сам підтвердить участь у «{title}».
        </p>
        {error ? (
          <p className="field-error" role="alert">{error}</p>
        ) : url ? (
          <>
            <QrCode text={url} label={`QR для вступу в товариство «${title}»`} />
            <p className="small muted">
              Діє ще близько {minutes} хв і оновлюється, поки цей екран відкритий. Скріншот швидко перестане працювати (строк - {SOCIETY_QR_MINUTES} хв).
            </p>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              <Button size="sm" variant="secondary" onClick={() => void copyText(url).then((ok) => toast.show(ok ? 'Посилання скопійовано' : 'Не вдалося скопіювати', ok ? 'success' : 'error'))}>
                <Icon name="copy" size={18} /> Копіювати посилання
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void shareLink(url, `Запрошення в «${title}»`)}>
                <Icon name="share" size={18} /> Поділитись
              </Button>
            </div>
          </>
        ) : (
          <Skeleton height={260} width={260} radius={16} />
        )}
      </div>
    </Sheet>
  )
}

/** Вибір існуючих користувачів: з учасників моїх зборів чи з моїх інших товариств. */
function UsersPicker({ society, uid, onDone }: { society: SocietyDoc; uid: string; onDone: () => void }) {
  const toast = useToast()
  const [source, setSource] = useState<'funds' | 'societies'>('funds')
  const [fid, setFid] = useState<string | null>(null)
  const [otherSid, setOtherSid] = useState<string | null>(null)
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)

  const funds = usePagedList<FundraiserDoc>('fundraisers', [where('ownerUid', '==', uid), orderBy('createdAt', 'desc')], uid, 50)
  const members = usePagedList<MemberDoc>(fid ? `fundraisers/${fid}/members` : null, [where('ownerUid', '==', uid)], `${uid}-${fid}`, 100)
  const mine = useLiveList<SocietyListItem>(`users/${uid}/societies`, [orderBy('joinedAt', 'desc')], uid)
  const other = useDoc<SocietyDoc>(otherSid ? `societies/${otherSid}` : null)

  const known = new Set(society.memberUids)
  const fundPeople = members.items.filter((m) => !known.has(m.uid) && m.uid !== uid).sort((a, b) => a.displayName.localeCompare(b.displayName, 'uk'))
  const societyPeople = (other.data?.slots ?? []).filter((s) => s.status === 'member' && s.uid && !known.has(s.uid) && s.uid !== uid)
  const chosen = Object.keys(picked).filter((key) => picked[key])

  const toggle = (key: string) => setPicked((current) => ({ ...current, [key]: !current[key] }))

  const send = async () => {
    setBusy(true)
    try {
      const targets = chosen.map((key) =>
        source === 'funds' ? { from: 'fundraiser' as const, fid: fid ?? '', uid: key } : { from: 'society' as const, sid: otherSid ?? '', key },
      )
      let invited = 0
      for (let i = 0; i < targets.length; i += 20) {
        invited += (await api.societyInviteAccounts({ sid: society.id, targets: targets.slice(i, i + 20) })).invited
      }
      toast.show(invited > 0 ? `Запрошень надіслано: ${invited}. Вони зʼявляться в людей у «Де я учасник»` : 'Нових запрошень немає', invited > 0 ? 'success' : 'info')
      setPicked({})
      onDone()
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }

  const reset = (next: 'funds' | 'societies') => {
    setSource(next)
    setPicked({})
  }

  return (
    <div className="stack-lg">
      <p className="muted small">Запрошення отримують ті, хто вже користується Збирайкою: учасники ваших зборів і товариств. Людина сама підтверджує участь.</p>
      <Segmented
        label="Звідки"
        value={source}
        options={[
          { value: 'funds', label: 'З моїх зборів' },
          { value: 'societies', label: 'З моїх товариств' },
        ]}
        onChange={reset}
      />
      {source === 'funds' ? (
        <>
          <div className="stack" role="radiogroup" aria-label="Збір">
            {funds.items.filter((f) => f.status !== 'deleted').map((f) => (
              <button key={f.id} type="button" role="radio" aria-checked={fid === f.id} className="card row-between" style={{ textAlign: 'left', borderColor: fid === f.id ? 'var(--primary)' : undefined }} onClick={() => { setFid(f.id); setPicked({}) }}>
                <span className="truncate">{f.title}</span>
                {fid === f.id && <Icon name="check" />}
              </button>
            ))}
            {!funds.loading && funds.items.length === 0 && <p className="muted small">У вас ще немає зборів.</p>}
          </div>
          {fid && (members.loading ? <Skeleton height={48} radius={14} /> : fundPeople.length === 0 ? <p className="muted small">У цьому збору немає нових людей для запрошення.</p> : (
            <div className="card card-flush list">
              {fundPeople.map((m) => (
                <label key={m.uid} className="list-row" style={{ gap: 12 }}>
                  <input type="checkbox" checked={picked[m.uid] === true} onChange={() => toggle(m.uid)} />
                  <span className="grow truncate">{m.displayName}</span>
                </label>
              ))}
            </div>
          ))}
        </>
      ) : (
        <>
          <div className="stack" role="radiogroup" aria-label="Товариство">
            {mine.items.filter((s) => s.sid !== society.id).map((s) => (
              <button key={s.sid} type="button" role="radio" aria-checked={otherSid === s.sid} className="card row-between" style={{ textAlign: 'left', borderColor: otherSid === s.sid ? 'var(--primary)' : undefined }} onClick={() => { setOtherSid(s.sid); setPicked({}) }}>
                <span className="truncate">{s.title}</span>
                {otherSid === s.sid && <Icon name="check" />}
              </button>
            ))}
            {!mine.loading && mine.items.filter((s) => s.sid !== society.id).length === 0 && <p className="muted small">Інших товариств у вас немає.</p>}
          </div>
          {otherSid && (other.loading ? <Skeleton height={48} radius={14} /> : societyPeople.length === 0 ? <p className="muted small">У цьому товаристві немає нових людей для запрошення.</p> : (
            <div className="card card-flush list">
              {societyPeople.map((s) => (
                <label key={s.key} className="list-row" style={{ gap: 12 }}>
                  <input type="checkbox" checked={picked[s.key] === true} onChange={() => toggle(s.key)} />
                  <span className="grow truncate">{s.nick}</span>
                </label>
              ))}
            </div>
          ))}
        </>
      )}
      <Button block loading={busy} disabled={chosen.length === 0} onClick={() => void send()}>
        Запросити{chosen.length > 0 ? ` (${chosen.length})` : ''}
      </Button>
    </div>
  )
}

function AddPeopleSheet({ open, onClose, society, uid }: { open: boolean; onClose: () => void; society: SocietyDoc; uid: string }) {
  const toast = useToast()
  const [mode, setMode] = useState<'names' | 'email' | 'users'>('names')
  const [names, setNames] = useState('')
  const [email, setEmail] = useState('')
  const [nick, setNick] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) {
      setNames('')
      setEmail('')
      setNick('')
    }
  }, [open])

  const addNames = () => {
    const list = names.split('\n').map((line) => line.trim()).filter(Boolean)
    setBusy(true)
    api
      .societyAddNames({ sid: society.id, names: list })
      .then(() => {
        toast.show('Імена додано. Люди стануть учасниками, коли самі підтвердять участь', 'success')
        onClose()
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  const inviteEmail = () => {
    setBusy(true)
    api
      .societyInviteEmail({ sid: society.id, email: email.trim(), nick: nick.trim() })
      .then(() => {
        toast.show('Запрошення створено. Повідомте людині самі: лист застосунок не надсилає', 'success')
        onClose()
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={open} onClose={onClose} title="Додати людей">
      <div className="stack-lg">
        <Segmented
          value={mode}
          options={[
            { value: 'names', label: 'Імена' },
            { value: 'email', label: 'Email' },
            { value: 'users', label: 'Користувачі' },
          ]}
          onChange={setMode}
        />
        {mode === 'names' && (
          <>
            <TextArea label="Імена" hint="Кожне імʼя з нового рядка. Поки людина не підтвердила участь, у складі лише її імʼя; для підтвердження дайте їй посилання або QR." value={names} onChange={(event) => setNames(event.target.value)} rows={4} autoFocus />
            <Button block loading={busy} disabled={names.trim() === ''} onClick={addNames}>
              Додати
            </Button>
          </>
        )}
        {mode === 'email' && (
          <>
            <p className="muted small">Ми збережемо лише відбиток пошти. Коли людина увійде з підтвердженим цим email, вона побачить запрошення в «Де я учасник» і сама підтвердить участь. Лист застосунок не надсилає.</p>
            <TextField label="Нік людини" value={nick} onChange={(event) => setNick(event.target.value)} maxLength={40} />
            <TextField label="Email" type="email" autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} />
            <Button block loading={busy} disabled={nick.trim() === '' || !email.includes('@')} onClick={inviteEmail}>
              Створити запрошення
            </Button>
          </>
        )}
        {mode === 'users' && <UsersPicker society={society} uid={uid} onDone={onClose} />}
      </div>
    </Sheet>
  )
}

function SettingsSheet({ open, onClose, society, mine }: { open: boolean; onClose: () => void; society: SocietyDoc; mine: SocietySlot }) {
  const toast = useToast()
  const [title, setTitle] = useState('')
  const [nick, setNick] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) {
      setTitle(society.title)
      setNick(mine.nick)
    }
  }, [open, society.title, mine.nick])

  const save = async () => {
    setBusy(true)
    try {
      if (title.trim() !== society.title) await api.societyRename({ sid: society.id, title: title.trim() })
      if (nick.trim() !== mine.nick) await api.societyNickSet({ sid: society.id, nick: nick.trim() })
      toast.show('Збережено', 'success')
      onClose()
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Налаштування товариства">
      <div className="stack-lg">
        <TextField label="Назва товариства" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} hint="Змінити назву може будь-який учасник" />
        <TextField label="Ваш нік тут" value={nick} onChange={(event) => setNick(event.target.value)} maxLength={40} hint="Глобальний нік профілю це не змінює" />
        <Button block loading={busy} disabled={title.trim() === '' || nick.trim() === ''} onClick={() => void save()}>
          Зберегти
        </Button>
      </div>
    </Sheet>
  )
}

/**
 * Збір товариства: назва береться з проєкції для учасників (одне читання на збір): публічна проєкція спільного збору
 * порожня, а учасники товариства мають доступ до проєкції для учасників автоматично.
 */
function FundRow({ fid }: { fid: string }) {
  const view = useDoc<FundraiserView>(`fundraisers/${fid}/views/participants`, 5 * 60_000)
  return (
    <Link to={`/${fid}`} className="list-row" style={{ color: 'inherit' }}>
      <div className="avatar">
        <Icon name="wallet" />
      </div>
      <div className="grow truncate" style={{ fontWeight: 650 }}>{view.data?.title ?? 'Збір'}</div>
      {view.data?.shared && <Chip tone="info">спільний</Chip>}
      <Icon name="chevron-right" className="faint" />
    </Link>
  )
}

function SlotRow({ slot, mine, byKey, society }: { slot: SocietySlot; mine: boolean; byKey: Map<string, SocietySlot>; society: SocietyDoc }) {
  const toast = useToast()
  const [busy, setBusy] = useState<'link' | 'remove' | null>(null)
  const adder = slot.addedBy ? byKey.get(slot.addedBy) : undefined

  const link = () => {
    setBusy('link')
    api
      .societySlotInvite({ sid: society.id, key: slot.key })
      .then(({ token }) => shareLink(joinUrl(window.location.origin, token), `Запрошення в «${society.title}»`))
      .then((result) => result === 'copied' && toast.show('Посилання скопійовано', 'success'))
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  const remove = () => {
    setBusy('remove')
    api
      .societyRemoveSlot({ sid: society.id, key: slot.key })
      .then(() => toast.show('Імʼя прибрано'))
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  return (
    <div className="list-row" style={{ gap: 10, opacity: slot.status === 'left' ? 0.65 : 1 }}>
      <div className="avatar">{initials(slot.nick)}</div>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="truncate" style={{ fontWeight: 650 }}>{slot.nick}</div>
        <div className="small muted truncate">{adder ? `Додав(ла): ${adder.nick}` : slot.addedBy === null && slot.status === 'member' ? 'Створив(ла) товариство' : ''}</div>
      </div>
      {mine && <Chip tone="info">це ви</Chip>}
      {slot.status === 'named' && (slot.invited ? <Chip tone="warning">{slot.emailMask ? `запрошено ${slot.emailMask}` : 'запрошено'}</Chip> : <Chip>очікує</Chip>)}
      {slot.status === 'left' && <Chip>вийшов(ла)</Chip>}
      {slot.status === 'named' && (
        <>
          <IconButton label={`Посилання для «${slot.nick}»`} disabled={busy !== null} onClick={link}>
            <Icon name="link" size={18} />
          </IconButton>
          <ConfirmButton size="sm" label={<Icon name="trash" size={18} />} confirmLabel="Прибрати?" aria-label={`Прибрати «${slot.nick}»`} loading={busy === 'remove'} onConfirm={remove} />
        </>
      )}
    </div>
  )
}

/** Сторінка товариства (`/<код 3…>`): склад, додавання людей, налаштування, вихід. Лише для учасників. */
export function SocietyPage({ sid }: { sid: string }) {
  const { user, ready } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const doc = useLiveDoc<SocietyDoc>(user ? `societies/${sid}` : null)
  const society = doc.data
  const [qrOpen, setQrOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [params] = useSearchParams()
  const [tab, setTab] = useState<'roster' | 'votes' | 'balance'>(params.get('tab') === 'votes' ? 'votes' : params.get('tab') === 'balance' ? 'balance' : 'roster')
  useDocumentTitle(society?.title)

  const mine = society?.slots.find((slot) => slot.status === 'member' && slot.uid === user?.uid)
  const byKey = useMemo(() => new Map((society?.slots ?? []).map((slot) => [slot.key, slot])), [society])

  if (ready && !user) {
    return (
      <>
        <TopBar back="/" title="Товариство" />
        <Page nav={false}>
          <Empty icon="lock" title="Товариство бачать лише учасники" text="Увійдіть в акаунт, який є учасником цього товариства." action={<Link to={`/login?next=${encodeURIComponent(`/${sid}`)}`} className="btn btn-primary">Увійти</Link>} />
        </Page>
      </>
    )
  }

  if (!ready || (user && doc.data === undefined && !doc.error)) {
    return (
      <>
        <TopBar back="/" title="Товариство" />
        <Page nav={false}>
          <div className="stack-lg">
            <Skeleton height={110} radius={20} />
            <Skeleton height={220} radius={20} />
          </div>
        </Page>
      </>
    )
  }

  if (!society || !mine || !user) {
    return (
      <>
        <TopBar back="/" title="Товариство" />
        <Page nav={false}>
          <Empty icon="lock" title="Товариство не знайдено" text="Його немає або ви не учасник. Склад бачать лише учасники: попросіть показати QR для вступу." action={<Link to="/" className="btn btn-secondary">На головну</Link>} />
        </Page>
      </>
    )
  }

  const active = society.slots.filter((slot) => slot.status !== 'left')
  const left = society.slots.filter((slot) => slot.status === 'left')
  const members = society.slots.filter((slot) => slot.status === 'member').sort((a, b) => (a.joinedAt ?? 0) - (b.joinedAt ?? 0))
  const named = society.slots.filter((slot) => slot.status === 'named')

  const leave = () => {
    setLeaving(true)
    api
      .societyLeave({ sid })
      .then((result) => {
        toast.show(result.dissolved ? 'Ви були останнім: товариство закрито' : 'Ви вийшли з товариства')
        navigate('/', { replace: true })
      })
      .catch(toast.error)
      .finally(() => setLeaving(false))
  }

  return (
    <>
      <TopBar
        back="/"
        title="Товариство"
        right={
          <IconButton label="Налаштування" onClick={() => setSettingsOpen(true)}>
            <Icon name="settings" />
          </IconButton>
        }
      />
      <Page nav={false}>
        <div className="stack-lg">
          <section className="card stack">
            <h1>{society.title}</h1>
            <p className="muted small">
              {members.length} {plural(members.length, ['учасник', 'учасники', 'учасників'])}
              {named.length > 0 ? `, ще не підтвердили: ${named.length}` : ''}. Ви - «{mine.nick}».
            </p>
          </section>

          <Tabs
            id="society"
            value={tab}
            options={[
              { value: 'roster', label: 'Склад' },
              { value: 'votes', label: 'Голосування' },
              { value: 'balance', label: 'Баланс' },
            ]}
            onChange={setTab}
          />

          {tab === 'balance' && <BalanceTab society={society} mine={mine} uid={user.uid} />}

          {tab === 'votes' && <VotesPanel hostId={society.id} uid={user.uid} voterCount={active.length} hostLabel={`У товаристві «${society.title}»`} />}

          {tab === 'roster' && (
            <>
              <section className="stack" aria-labelledby="soc-add">
                <h2 id="soc-add">Додати людей</h2>
                <Button block onClick={() => setQrOpen(true)}>
                  <Icon name="qr" size={20} /> Показати QR
                </Button>
                <Button block variant="secondary" onClick={() => setAddOpen(true)} disabled={society.slots.length >= MAX_SOCIETY_SLOTS}>
                  <Icon name="plus" size={18} /> Імена, email, користувачі
                </Button>
              </section>

              <section className="stack" aria-labelledby="soc-roster">
                <h2 id="soc-roster">Склад</h2>
                <div className="card card-flush list">
                  {[...members, ...named].map((slot) => (
                    <SlotRow key={slot.key} slot={slot} mine={slot.key === mine.key} byKey={byKey} society={society} />
                  ))}
                </div>
                {active.length >= MAX_SOCIETY_SLOTS && <p className="small muted">Досягнуто ліміту складу ({MAX_SOCIETY_SLOTS}).</p>}
                {left.length > 0 && (
                  <details>
                    <summary className="small muted" style={{ cursor: 'pointer' }}>Вийшли ({left.length})</summary>
                    <div className="card card-flush list" style={{ marginTop: 8 }}>
                      {left.map((slot) => (
                        <SlotRow key={slot.key} slot={slot} mine={false} byKey={byKey} society={society} />
                      ))}
                    </div>
                  </details>
                )}
              </section>

              <section className="stack" aria-labelledby="soc-funds">
                <h2 id="soc-funds">Збори товариства</h2>
                {society.attachments.length === 0 ? (
                  <p className="muted small">Збір на товариство бачать усі його учасники в «Де я учасник» без коду з чека, а склад збору веде товариство.</p>
                ) : (
                  <div className="card card-flush list">
                    {society.attachments.map((attachment) => (
                      <FundRow key={attachment.id} fid={attachment.id} />
                    ))}
                  </div>
                )}
                <Link to={`/new?society=${sid}`} className="btn btn-secondary">
                  <Icon name="plus" size={18} /> Створити збір на товариство
                </Link>
              </section>

              <section className="stack">
                <ConfirmButton block label="Вийти з товариства" confirmLabel="Точно вийти? Натисніть ще раз" loading={leaving} onConfirm={leave} />
                <p className="small muted">Вилучити іншу людину неможливо: вона виходить сама. Коли виходить остання людина, товариство зникає.</p>
              </section>
            </>
          )}
        </div>
      </Page>
      <QrSheet open={qrOpen} onClose={() => setQrOpen(false)} sid={sid} title={society.title} />
      <AddPeopleSheet open={addOpen} onClose={() => setAddOpen(false)} society={society} uid={user.uid} />
      <SettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} society={society} mine={mine} />
    </>
  )
}
