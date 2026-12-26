import { AnimatePresence, motion } from 'motion/react'
import { orderBy, where } from 'firebase/firestore'
import { Link } from 'react-router'
import { useEffect, useState, type ReactNode } from 'react'
import {
  DAY,
  DEFAULT_TEMPLATE,
  TEMPLATE_VARS,
  VIS_KEYS,
  amountAt,
  findUnknownPlaceholders,
  formatUah,
  fromKyiv,
  jarLink,
  mergePeopleIntoAudience,
  kyivParts,
  normalizeVisibility,
  parseUah,
  periodIndexAt,
  type Audience,
  type FundraiserDoc,
  type JarConfig,
  type Level,
  type PeopleListDoc,
  type SocietyDoc,
  type SocietyListItem,
  type TargetMode,
  type VisKey,
  type Visibility,
} from '@zbyraika/shared'
import { api, type MonobankJar } from '../../api'
import { LEVEL_LABELS, VIS_LABELS, VIS_ORDER } from '../../i18n/uk'
import { fromKyivInputDate, toKyivInputDate } from '../../lib/format'
import { invalidateDoc, useDoc, useLiveList } from '../../lib/useDoc'
import { useNow } from '../../lib/useNow'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { Banner, Chip } from '../../ui/Feedback'
import { Icon, type IconName } from '../../ui/Icon'
import { MoneyField, Segmented, Switch, TextArea, TextField } from '../../ui/Inputs'
import { EmbedBlock } from '../../ui/EmbedBlock'
import { SavedListChooser } from '../../ui/SavedListChooser'
import { Sheet } from '../../ui/Sheet'
import { DeleteSection } from './DeleteSection'
import { JarsPanel } from './JarControls'
import { useAuth } from '../../state/AuthContext'

function Section({ title, icon, children }: { title: string; icon: IconName; children: ReactNode }) {
  return (
    <section className="card stack-lg">
      <div className="row">
        <div className="avatar" style={{ width: 36, height: 36, borderRadius: 12 }}>
          <Icon name={icon} size={20} />
        </div>
        <h2>{title}</h2>
      </div>
      {children}
    </section>
  )
}

function useSave(fid: string) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const save = async (patch: Record<string, unknown>, message = 'Збережено') => {
    setBusy(true)
    try {
      await api.fundraiserUpdate({ fid, patch })
      invalidateDoc(`fundraisers/${fid}/views/public`, `fundraisers/${fid}/views/participants`)
      toast.show(message, 'success')
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }
  return { busy, save }
}

const pad = (n: number) => String(n).padStart(2, '0')
const toInputDate = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const fromInputDate = (value: string, endOfDay: boolean) => new Date(`${value}T${endOfDay ? '23:59:59' : '00:00:00'}`).getTime()

// ---------- Основне ----------

function BasicsSection({ f }: { f: FundraiserDoc }) {
  const { busy, save } = useSave(f.id)
  const [title, setTitle] = useState(f.title)
  const [description, setDescription] = useState(f.description)
  const [coverUrl, setCoverUrl] = useState(f.coverUrl ?? '')
  const coverInvalid = coverUrl.trim() !== '' && !/^https:\/\/\S+$/i.test(coverUrl.trim())
  return (
    <Section title="Основне" icon="edit">
      <TextField label="Назва" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} />
      <TextArea label="Опис" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={4000} />
      <TextField label="Обкладинка (посилання на фото)" hint="Лише https://. Фото ми не зберігаємо, лише посилання." value={coverUrl} onChange={(event) => setCoverUrl(event.target.value)} error={coverInvalid ? 'Потрібне посилання, що починається з https://' : null} placeholder="https://" inputMode="url" />
      <Button loading={busy} disabled={!title.trim() || coverInvalid} onClick={() => void save({ title: title.trim(), description: description.trim(), coverUrl: coverUrl.trim() || null })}>
        Зберегти
      </Button>
    </Section>
  )
}

// ---------- Ціль і строки ----------

function TargetSection({ f }: { f: FundraiserDoc }) {
  const toast = useToast()
  const { busy, save } = useSave(f.id)
  // Спільний збір товариства (розділ 21): режим покриття витрат закріплений, змінюються лише строки.
  const locked = f.shared != null
  const isCover = f.target.mode === 'cover_expenses' || f.target.mode === 'cover_reserve'
  const [kind, setKind] = useState<'none' | 'sum' | 'cover'>(isCover ? 'cover' : f.target.amount !== null ? 'sum' : 'none')
  const [reserve, setReserve] = useState(f.target.mode === 'cover_reserve')
  const [amount, setAmount] = useState(f.target.amount !== null ? String(f.target.amount / 100) : '')
  const [mode, setMode] = useState<TargetMode>(isCover ? 'fixed' : f.target.mode)
  const [onReach, setOnReach] = useState(f.target.onReach)
  const [hasDeadline, setHasDeadline] = useState(f.deadlineAt !== null)
  const [deadline, setDeadline] = useState(f.deadlineAt !== null ? toInputDate(f.deadlineAt) : '')
  const [start, setStart] = useState(toInputDate(f.startsAt))

  const submit = () => {
    const kopiykas = kind === 'sum' ? parseUah(amount) : null
    if (kind === 'sum' && (kopiykas === null || kopiykas <= 0)) {
      toast.show('Вкажіть цільову суму', 'error')
      return
    }
    const startsAt = fromInputDate(start, false)
    const deadlineAt = hasDeadline && deadline ? fromInputDate(deadline, true) : null
    if (locked) {
      void save({ startsAt, deadlineAt })
      return
    }
    const target =
      kind === 'cover'
        ? { amount: null, mode: reserve ? ('cover_reserve' as const) : ('cover_expenses' as const), onReach: 'continue' as const }
        : { amount: kopiykas, mode, onReach }
    void save({ target, startsAt, deadlineAt })
  }

  return (
    <Section title="Ціль і строки" icon="chart">
      {locked && (
        <p className="field-hint">
          Це спільний збір товариства: його мета - покрити витрати, тож ціль і режим не змінюються. Витрати й передачі грошей ведуть самі учасники на сторінці збору.
        </p>
      )}
      {!locked && <Segmented
        label="Ціль збору"
        value={kind}
        options={[
          { value: 'none', label: 'Без цілі' },
          { value: 'sum', label: 'Сума' },
          { value: 'cover', label: 'Покрити витрати' },
        ]}
        onChange={setKind}
      />}
      <AnimatePresence initial={false}>
        {!locked && kind === 'cover' && (
          <motion.p className="field-hint" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
            Цільової суми немає. Витрати заносяться як звичайно, а на сторінці збору видно, скільки треба докинути, щоб вийти на нуль
            (і орієнтир на кожного, якщо задано список). Збір сам не закривається.
          </motion.p>
        )}
        {!locked && kind === 'cover' && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
            <Switch checked={reserve} onChange={setReserve} label="Тримати запас під плани" description="Виходити в мінус вкрай небажано: докидати слід ще й на заплановані витрати з вкладки «Плани», з початку їхніх вікон" />
          </motion.div>
        )}
        {!locked && kind === 'sum' && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
            <div className="stack-lg" style={{ paddingTop: 4 }}>
              <MoneyField label="Цільова сума, ₴" value={amount} onChange={setAmount} />
              <Segmented
                label="Як рахувати прогрес"
                value={mode}
                options={[
                  { value: 'fixed', label: 'Усе зібране' },
                  { value: 'minus_expenses', label: 'Мінус витрати' },
                ]}
                onChange={setMode}
              />
              <p className="field-hint">
                {mode === 'fixed'
                  ? 'Збирали 1000 ₴, витратили 200 ₴: у прогресі лишається 1000 ₴. Ціль не змінюється, доки на рахунку не назбирано всю суму.'
                  : 'Збирали 1000 ₴, витратили 200 ₴: у прогресі показується 800 ₴ (скільки лишилось на рахунку).'}
              </p>
              <Segmented
                label="Коли ціль досягнуто"
                value={onReach}
                options={[
                  { value: 'autoclose', label: 'Закрити збір' },
                  { value: 'continue', label: 'Збирати далі' },
                ]}
                onChange={setOnReach}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="divider" />
      <TextField label="Початок збору" type="date" value={start} onChange={(event) => setStart(event.target.value)} />
      <Switch checked={hasDeadline} onChange={setHasDeadline} label="Є дедлайн" description="Після дедлайну лічильник покаже «прострочено на…»" />
      {hasDeadline && <TextField label="Дедлайн" type="date" value={deadline} min={start} onChange={(event) => setDeadline(event.target.value)} />}
      <Button loading={busy} onClick={submit} disabled={!start || (hasDeadline && !deadline)}>
        Зберегти
      </Button>
    </Section>
  )
}

// ---------- Способи внесення й банки ----------

function MethodsSection({ f }: { f: FundraiserDoc }) {
  if (f.shared) {
    return (
      <Section title="Способи внесення" icon="wallet">
        <p className="field-hint">
          У спільному зборі гроші не збираються на одну людину й банок немає: учасники передають їх одне одному, а кожна передача записується з тим, кому саме. Кнопки «Додати витрату» і «Передати гроші» - на сторінці збору.
        </p>
      </Section>
    )
  }
  return <MethodsForm f={f} />
}

function MethodsForm({ f }: { f: FundraiserDoc }) {
  const { busy, save } = useSave(f.id)
  const toast = useToast()
  const [cash, setCash] = useState(f.methods.cash)
  const [noncash, setNoncash] = useState(f.methods.noncash)
  const dirty = cash !== f.methods.cash || noncash !== f.methods.noncash

  return (
    <Section title="Способи внесення" icon="wallet">
      <Switch checked={cash} onChange={setCash} label="Готівка" description="Ви вносите суму вручну після отримання грошей" />
      <Switch checked={noncash} onChange={setNoncash} label="Безготівка" description="Переказ на картку: теж вноситься вручну" />
      {dirty && (
        <Button loading={busy} onClick={() => void save({ methods: { cash, noncash } })}>
          Зберегти
        </Button>
      )}
      <div className="divider" />
      <JarsPanel target={{ kind: 'fundraiser', id: f.id, jars: f.methods.jars }} />
    </Section>
  )
}

// ---------- Цільова аудиторія ----------

type AudienceKind = 'none' | 'range' | 'list'

/** Збір на товариство: склад веде товариство, його не редагують вручну; тут же відвʼязування. */
function SocietyAudienceSection({ f }: { f: FundraiserDoc }) {
  const toast = useToast()
  const society = useDoc<SocietyDoc>(f.societyId ? `societies/${f.societyId}` : null)
  const [busy, setBusy] = useState(false)

  const detach = () => {
    setBusy(true)
    api
      .societyDetachFund({ fid: f.id })
      .then(() => toast.show('Збір відвʼязано від товариства. Список лишився звичайним', 'success'))
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <Section title="Цільова аудиторія" icon="users">
      <p className="muted small">
        Склад збору веде товариство{society.data ? ` «${society.data.title}»` : ''}: нові учасники зʼявляються тут самі, ті, що вийшли, зникають із майбутнього складу, а внесені гроші лишаються в історії. Учасники товариства бачать цей збір у «Де я учасник» без коду з чека.
      </p>
      {society.data && (
        <Link to={`/${society.data.id}`} className="btn btn-secondary">
          Відкрити товариство
        </Link>
      )}
      <ConfirmButton block label="Відвʼязати від товариства" confirmLabel="Точно відвʼязати? Натисніть ще раз" loading={busy} onConfirm={detach} />
      <p className="field-hint">Після відвʼязування список лишається звичайним з тими самими позиціями, але доступ «через товариство» припиняється, а склад більше не оновлюється сам.</p>
    </Section>
  )
}

/** Призначити готовий збір на одне з моїх товариств (лише збір без внесків, привʼязаних до людей). */
function AttachToSociety({ f }: { f: FundraiserDoc }) {
  const toast = useToast()
  const { user } = useAuth()
  const societies = useLiveList<SocietyListItem>(user ? `users/${user.uid}/societies` : null, [orderBy('joinedAt', 'desc')], user?.uid ?? '')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  if (societies.items.length === 0) return null
  const blocked = Object.keys(f.totals.byKey).length > 0

  const attach = (sid: string) => {
    setBusy(sid)
    api
      .societyAttachFund({ sid, fid: f.id })
      .then(() => {
        toast.show('Збір призначено на товариство', 'success')
        setOpen(false)
      })
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  return (
    <>
      <Button variant="secondary" disabled={blocked} onClick={() => setOpen(true)}>
        <Icon name="users" size={18} /> Призначити на товариство
      </Button>
      {blocked && <p className="field-hint">У збору вже є внески, привʼязані до людей зі списку: призначити його на товариство не можна. Створіть новий збір на товариство.</p>}
      <Sheet open={open} onClose={() => setOpen(false)} title="Призначити на товариство">
        <div className="stack-lg">
          <p className="muted small">Склад збору замінить склад товариства й далі оновлюватиметься сам. Учасники товариства отримають доступ до збору без коду з чека. Призначити збір може лише учасник товариства.</p>
          <div className="stack">
            {societies.items.map((item) => (
              <Button key={item.sid} variant="secondary" loading={busy === item.sid} disabled={busy !== null} onClick={() => attach(item.sid)}>
                {item.title}
              </Button>
            ))}
          </div>
        </div>
      </Sheet>
    </>
  )
}

function AudienceSection({ f }: { f: FundraiserDoc }) {
  const toast = useToast()
  const { user } = useAuth()
  const { busy, save } = useSave(f.id)
  const lists = useLiveList<PeopleListDoc>(user ? 'peopleLists' : null, [where('ownerUid', '==', user?.uid ?? '')], user?.uid ?? '')
  const [pickList, setPickList] = useState(false)
  const initialKind: AudienceKind = f.audience ? f.audience.kind : 'none'
  const [kind, setKind] = useState<AudienceKind>(initialKind)
  const [label, setLabel] = useState(f.audience?.label ?? 'квартира')
  const [min, setMin] = useState(f.audience?.kind === 'range' ? String(f.audience.min) : '1')
  const [max, setMax] = useState(f.audience?.kind === 'range' ? String(f.audience.max) : '120')
  const [items, setItems] = useState(f.audience?.kind === 'list' ? f.audience.items.map((i) => i.name).join('\n') : '')

  const submit = () => {
    let audience: Audience | null = null
    if (kind === 'range') {
      const lo = Number(min)
      const hi = Number(max)
      if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 1 || hi < lo) {
        toast.show('Перевірте діапазон: від меншого до більшого, цілі числа', 'error')
        return
      }
      audience = { kind: 'range', label: label.trim() || 'позиція', min: lo, max: hi }
    } else if (kind === 'list') {
      const names = items.split('\n').map((s) => s.trim()).filter(Boolean)
      if (names.length === 0) {
        toast.show('Додайте хоча б одну позицію', 'error')
        return
      }
      // Зберігаємо ключі вже наявних позицій, щоб не губити привʼязку внесків при перейменуванні порядку.
      const existing = f.audience?.kind === 'list' ? f.audience.items : []
      const used = new Set<string>()
      audience = {
        kind: 'list',
        label: label.trim() || 'позиція',
        items: names.map((name) => {
          const match = existing.find((e) => e.name === name && !used.has(e.key))
          if (match) used.add(match.key)
          return { key: match?.key ?? '', name }
        }),
      }
    }
    void save({ audience })
  }

  return (
    <Section title="Цільова аудиторія" icon="users">
      <Segmented
        label="Для кого збір"
        value={kind}
        options={[
          { value: 'none', label: 'Для всіх' },
          { value: 'range', label: 'Діапазон' },
          { value: 'list', label: 'Список' },
        ]}
        onChange={setKind}
      />
      <p className="field-hint">
        {kind === 'none' && 'Будь-хто може вносити, імена вказуються довільно.'}
        {kind === 'range' && 'Наприклад, квартири 1-120: кожен платіж привʼязується до однієї позиції.'}
        {kind === 'list' && 'Наприклад, відділи компанії чи конкретні люди.'}
      </p>
      {kind !== 'none' && <TextField label="Як називається позиція" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={40} placeholder="квартира, відділ, учень…" />}
      {kind === 'range' && (
        <div className="row">
          <TextField label="Від" inputMode="numeric" value={min} onChange={(event) => setMin(event.target.value.replace(/\D/g, ''))} />
          <TextField label="До" inputMode="numeric" value={max} onChange={(event) => setMax(event.target.value.replace(/\D/g, ''))} />
        </div>
      )}
      {kind === 'list' && <TextArea label="Позиції (кожна з нового рядка)" value={items} onChange={(event) => setItems(event.target.value)} rows={6} />}
      {lists.items.length > 0 && (
        <Button variant="secondary" onClick={() => setPickList(true)}>
          <Icon name="users" size={18} /> Додати зі збереженого списку
        </Button>
      )}
      <Sheet open={pickList} onClose={() => setPickList(false)} title="Додати зі збереженого списку">
        <div className="stack-lg">
          <p className="muted small">
            Люди зі списку додадуться до цього збору (наявні не видаляються, імена оновляться). Вони матимуть той самий ідентифікатор, що й в інших ваших зборах з цим списком.
          </p>
          {f.audience?.kind === 'range' && <Banner tone="warning">Діапазон буде замінено списком.</Banner>}
          <SavedListChooser
            lists={lists.items}
            onPick={(list) => {
              setPickList(false)
              void save({ audience: mergePeopleIntoAudience(f.audience, list.people, label.trim() || 'учасник') }, `Додано зі списку «${list.title}»`)
            }}
          />
        </div>
      </Sheet>
      {f.totals.paymentsCount > 0 && kind !== initialKind && <Banner tone="warning">Уже внесені платежі збережуть свої записи, але привʼязка до нового списку може не збігатися.</Banner>}
      <Button loading={busy} onClick={submit} disabled={kind === initialKind && kind === 'none'}>
        Зберегти
      </Button>
      <AttachToSociety f={f} />
    </Section>
  )
}

// ---------- Видимість ----------

function VisibilitySection({ f }: { f: FundraiserDoc }) {
  const { busy, save } = useSave(f.id)
  const [draft, setDraft] = useState<Visibility>(() => normalizeVisibility(f.visibility))
  const effective = normalizeVisibility(draft)
  const dirty = VIS_KEYS.some((key) => effective[key] !== f.visibility[key])
  const levels: Level[] = ['public', 'participants', 'hidden']

  return (
    <Section title="Хто що бачить" icon="eye">
      <p className="muted small">«Усім» - публічна сторінка за посиланням. «Учасникам» - ті, хто приєднався за кодом із чека. «Нікому» - бачите лише ви. Назва, опис і обкладинка завжди публічні.</p>
      <div className="visibility-grid">
        {VIS_ORDER.filter((key) => key !== 'unpaid' || f.audience?.kind === 'list').map((key: VisKey) => {
          const clamped = effective[key] !== draft[key]
          return (
            <div key={key} className="stack" style={{ padding: '12px 0', borderBottom: '1px solid var(--border)', gap: 8 }}>
              <div>
                <div style={{ fontWeight: 650 }}>{VIS_LABELS[key].title}</div>
                <div className="small muted">{VIS_LABELS[key].description}</div>
              </div>
              <Segmented value={effective[key]} options={levels.map((level) => ({ value: level, label: LEVEL_LABELS[level] }))} onChange={(level) => setDraft({ ...draft, [key]: level })} />
              {clamped && <div className="field-hint" style={{ color: 'var(--warning)' }}>Обмежено: похідні дані не можуть бути видимішими за джерело.</div>}
            </div>
          )
        })}
      </div>
      <Button loading={busy} disabled={!dirty} onClick={() => void save({ visibility: effective })}>
        Зберегти
      </Button>
    </Section>
  )
}

// ---------- Telegram ----------

const VAR_HINTS: Record<(typeof TEMPLATE_VARS)[number], string> = {
  amount: 'сума поповнення',
  collected: 'усього зібрано',
  target: 'цільова сума',
  percent: 'відсоток цілі',
  remaining: 'скільки лишилось',
  title: 'назва збору',
}

function TelegramSection({ f }: { f: FundraiserDoc }) {
  const toast = useToast()
  const [busy, setBusy] = useState<'save' | 'test' | null>(null)
  const [enabled, setEnabled] = useState(f.telegram.enabled)
  const [chatId, setChatId] = useState(f.telegram.chatId)
  const [template, setTemplate] = useState(f.telegram.template || DEFAULT_TEMPLATE)
  const [onBank, setOnBank] = useState(f.telegram.onBank)
  const [onManual, setOnManual] = useState(f.telegram.onManual)
  const [token, setToken] = useState('')
  const [help, setHelp] = useState(false)
  const unknown = findUnknownPlaceholders(template)

  const submit = (test: boolean) => {
    setBusy(test ? 'test' : 'save')
    api
      .telegramSet({ fid: f.id, enabled, chatId: chatId.trim(), template: template.trim(), onBank, onManual, ...(token.trim() ? { botToken: token.trim() } : {}) })
      .then(async () => {
        setToken('')
        toast.show('Збережено', 'success')
        if (test) {
          const result = await api.telegramTest({ fid: f.id })
          toast.show(result.ok ? 'Тестове повідомлення надіслано' : `Telegram не прийняв повідомлення: ${result.description ?? 'помилка'}`, result.ok ? 'success' : 'error')
        }
      })
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  return (
    <Section title="Сповіщення в Telegram" icon="send">
      <Switch checked={enabled} onChange={setEnabled} label="Писати в групу про нові поповнення" />
      {enabled && (
        <>
          <TextField label={f.telegram.hasToken ? 'Токен бота (збережено, введіть новий, щоб замінити)' : 'Токен бота'} type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} placeholder={f.telegram.hasToken ? '••••••••••' : '123456:ABC…'} />
          <TextField label="ID групи" value={chatId} onChange={(event) => setChatId(event.target.value)} placeholder="-1001234567890" inputMode="text" />
          <TextArea label="Шаблон повідомлення" value={template} onChange={(event) => setTemplate(event.target.value)} maxLength={500} error={unknown.length > 0 ? `Невідомі підстановки: ${unknown.map((u) => `{${u}}`).join(', ')}` : null} />
          <div className="stack" style={{ gap: 6 }}>
            <span className="label">Вставити підстановку</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {TEMPLATE_VARS.map((name) => (
                <button key={name} type="button" className="chip chip-info" title={VAR_HINTS[name]} onClick={() => setTemplate((t) => `${t}{${name}}`)}>
                  {`{${name}}`}
                </button>
              ))}
            </div>
            <p className="field-hint">У повідомленні немає імен і персональних даних: лише суми й назва збору.</p>
          </div>
          <Switch checked={onBank} onChange={setOnBank} label="Поповнення з банки" description="Коли функція знайшла нову транзакцію" />
          <Switch checked={onManual} onChange={setOnManual} label="Внесок вручну" description="Коли ви самі додали внесок" />
        </>
      )}
      <div className="row">
        <Button className="grow" loading={busy === 'save'} disabled={unknown.length > 0 || (enabled && (!chatId.trim() || (!f.telegram.hasToken && !token.trim())))} onClick={() => submit(false)}>
          Зберегти
        </Button>
        {enabled && f.telegram.hasToken && (
          <Button className="grow" variant="secondary" loading={busy === 'test'} disabled={unknown.length > 0 || !chatId.trim()} onClick={() => submit(true)}>
            Зберегти й перевірити
          </Button>
        )}
      </div>
      <button type="button" className="small" style={{ color: 'var(--primary)', fontWeight: 700, textAlign: 'left' }} onClick={() => setHelp((v) => !v)}>
        {help ? 'Сховати інструкцію' : 'Як налаштувати бота?'}
      </button>
      <AnimatePresence initial={false}>
        {help && (
          <motion.ol className="stack muted" style={{ paddingLeft: 20, overflow: 'hidden' }} initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}>
            <li>У Telegram відкрийте <strong>@BotFather</strong>, надішліть <code>/newbot</code>, придумайте імʼя бота. BotFather пришле <strong>токен</strong>: вставте його вище.</li>
            <li>Додайте створеного бота в потрібну групу (як звичайного учасника).</li>
            <li>Напишіть у групі будь-яке повідомлення. Щоб дізнатись <strong>ID групи</strong>, додайте в групу бота <strong>@getidsbot</strong> (або відкрийте у браузері <code>api.telegram.org/bot&lt;токен&gt;/getUpdates</code> і знайдіть <code>chat.id</code>). Для груп ID починається з мінуса.</li>
            <li>Вставте ID, натисніть «Зберегти й перевірити»: у групу прийде тестове повідомлення.</li>
          </motion.ol>
        )}
      </AnimatePresence>
    </Section>
  )
}

// ---------- Періодичність ----------

type RepeatKind = 'month' | 'days'
type StartMode = 'month' | 'date'

const pad2 = (n: number) => String(n).padStart(2, '0')

/** Розклад внесків: період (місяць або кількість днів), початок (з початку місяця чи з дати), сума, кінець. */
function RecurringSection({ f }: { f: FundraiserDoc }) {
  const { busy, save } = useSave(f.id)
  const toast = useToast()
  const now = useNow()
  const rec = f.recurring ?? null
  // Початок і тип періоду після перших внесків змінювати не можна: минуле не переписується.
  const locked = rec !== null && (f.totals.collected !== 0 || Object.keys(f.totals.byKey).length > 0)
  const current = rec ? periodIndexAt(rec, now) : -1
  const currentAmount = rec ? amountAt(rec.amounts, Math.max(current, 0)) : 0
  const anchorParts = kyivParts(rec?.anchor ?? now)

  const [enabled, setEnabled] = useState(rec !== null)
  const [kind, setKind] = useState<RepeatKind>(rec?.period.kind ?? 'month')
  const [days, setDays] = useState(rec?.period.kind === 'days' ? String(rec.period.days) : '14')
  const [startMode, setStartMode] = useState<StartMode>(rec && anchorParts.d !== 1 ? 'date' : 'month')
  const [startMonth, setStartMonth] = useState(`${anchorParts.y}-${pad2(anchorParts.m)}`)
  const [startDate, setStartDate] = useState(toKyivInputDate(rec?.anchor ?? now))
  const [amount, setAmount] = useState(rec ? String(currentAmount / 100) : '')
  const [hasUntil, setHasUntil] = useState(rec?.until != null)
  const [until, setUntil] = useState(toKyivInputDate(rec?.until ?? now + 180 * DAY))

  const kopiykas = parseUah(amount)
  const daysNum = Number(days)
  const daysOk = kind !== 'days' || (Number.isInteger(daysNum) && daysNum >= 1 && daysNum <= 366)
  const valid = kopiykas !== null && kopiykas > 0 && daysOk && (!hasUntil || until !== '')

  const submit = () => {
    if (!enabled) {
      void save({ recurring: null }, 'Періодичність вимкнено')
      return
    }
    if (!valid || kopiykas === null) {
      toast.show('Перевірте суму й період', 'error')
      return
    }
    const [y = 0, m = 1] = startMonth.split('-').map(Number)
    const anchor = rec && locked ? rec.anchor : startMode === 'month' ? fromKyiv({ y, m, d: 1, h: 0, mi: 0, s: 0 }) : fromKyivInputDate(startDate, false)
    const period = rec && locked ? rec.period : kind === 'month' ? ({ kind: 'month' } as const) : ({ kind: 'days', days: daysNum } as const)
    // Нова сума діє з наступного періоду; минулі й поточний лишаються за старою сумою.
    let amounts = [{ from: 0, amount: kopiykas }]
    if (rec && kopiykas === currentAmount) amounts = rec.amounts
    else if (rec && current >= 0) amounts = [...rec.amounts.filter((entry) => entry.from <= current), { from: current + 1, amount: kopiykas }]
    void save({ recurring: { period, anchor, until: hasUntil ? fromKyivInputDate(until, true) : null, amounts } }, 'Розклад збережено')
  }

  return (
    <Section title="Періодичність внесків" icon="calendar">
      {!f.audience ? (
        <Banner tone="info">Спершу задайте список або діапазон учасників у розділі «Для кого збір»: періодичні внески рахуються по учасниках.</Banner>
      ) : (
        <>
          <Switch
            checked={enabled}
            onChange={setEnabled}
            label="Періодичний збір"
            description={
              f.audience.kind === 'list'
                ? 'Кожен учасник списку вносить фіксовану суму за кожен період. Видно, хто вніс, а хто ні; приховані внески недоступні.'
                : 'Діапазон: внесок бажаний, але не обовʼязковий. Видно, хто вносив за які періоди, без боргів.'
            }
          />
          {enabled && (
            <>
              {locked ? (
                <p className="field-hint">Початок і тип періоду змінити не можна, коли вже є внески: минуле не переписується. Нова сума діє з наступного періоду.</p>
              ) : (
                <>
                  <Segmented
                    label="Період"
                    value={kind}
                    options={[
                      { value: 'month', label: 'Місяць' },
                      { value: 'days', label: 'Кількість днів' },
                    ]}
                    onChange={setKind}
                  />
                  {kind === 'days' && <TextField label="Кількість днів у періоді" inputMode="numeric" value={days} onChange={(event) => setDays(event.target.value.replace(/\D/g, ''))} error={daysOk ? null : 'Від 1 до 366'} />}
                  <Segmented
                    label="Початок першого періоду"
                    value={startMode}
                    options={[
                      { value: 'month', label: 'З початку місяця' },
                      { value: 'date', label: 'З дати' },
                    ]}
                    onChange={setStartMode}
                  />
                  {startMode === 'month' ? (
                    <TextField label="Місяць" type="month" value={startMonth} onChange={(event) => setStartMonth(event.target.value)} />
                  ) : (
                    <TextField label="Дата початку" type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
                  )}
                </>
              )}
              <MoneyField label="Сума на людину за період, ₴" value={amount} onChange={setAmount} hint={rec ? 'Нова сума діє з наступного періоду' : undefined} />
              <Switch checked={hasUntil} onChange={setHasUntil} label="Є кінцева дата" description="Після неї нові періоди не починаються" />
              {hasUntil && <TextField label="Кінцева дата" type="date" value={until} onChange={(event) => setUntil(event.target.value)} />}
            </>
          )}
          <Button loading={busy} disabled={enabled && !valid} onClick={submit}>
            Зберегти
          </Button>
        </>
      )}
    </Section>
  )
}

export function SettingsTab({ f }: { f: FundraiserDoc }) {
  return (
    <div className="stack-lg">
      <BasicsSection f={f} />
      <TargetSection f={f} />
      <MethodsSection f={f} />
      {f.societyId ? <SocietyAudienceSection f={f} /> : <AudienceSection key={JSON.stringify(f.audience)} f={f} />}
      <RecurringSection f={f} />
      <VisibilitySection f={f} />
      <TelegramSection f={f} />
      <Section title="Вбудувати на сайт" icon="link">
        <EmbedBlock target={f.id} title={f.title} />
      </Section>
      <DeleteSection f={f} />
    </div>
  )
}
