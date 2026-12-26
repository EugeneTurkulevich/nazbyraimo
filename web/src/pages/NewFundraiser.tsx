import { AnimatePresence, motion } from 'motion/react'
import { orderBy, where } from 'firebase/firestore'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { mergePeopleIntoAudience, parseUah, type AudienceInput, type PeopleListDoc, type SocietyListItem } from '@zbyraika/shared'
import { api } from '../api'
import { VERIFY_HINT } from '../i18n/uk'
import { plural } from '../lib/format'
import { useLiveList } from '../lib/useDoc'
import { useAuth } from '../state/AuthContext'
import { useToast } from '../state/ToastContext'
import { Button } from '../ui/Button'
import { Banner } from '../ui/Feedback'
import { Icon } from '../ui/Icon'
import { MoneyField, Segmented, SelectField, Switch, TextArea, TextField } from '../ui/Inputs'
import { Page, TopBar } from '../ui/Layout'
import { SavedListChooser } from '../ui/SavedListChooser'

const toInput = (ms: number) => {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function NewFundraiserPage() {
  const { user, ready, verified, sendVerification, reloadUser } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [title, setTitle] = useState('')
  const [amount, setAmount] = useState('')
  const [hasDeadline, setHasDeadline] = useState(false)
  const [deadline, setDeadline] = useState(toInput(Date.now() + 30 * 86_400_000))
  // `/new?society=<код>` - збір на товариство (кнопка на сторінці товариства).
  const [params] = useSearchParams()
  const presetSociety = params.get('society')
  const [more, setMore] = useState(Boolean(presetSociety))
  const [description, setDescription] = useState('')
  const [coverUrl, setCoverUrl] = useState('')
  const [mode, setMode] = useState<'fixed' | 'minus_expenses'>('fixed')
  const [cover, setCover] = useState(false)
  const [reserve, setReserve] = useState(false)
  const [autoclose, setAutoclose] = useState(false)
  const [audienceKind, setAudienceKind] = useState<'none' | 'range' | 'list' | 'society'>(presetSociety ? 'society' : 'none')
  const [societyChoice, setSocietyChoice] = useState(presetSociety ?? '')
  const [label, setLabel] = useState('квартира')
  const [min, setMin] = useState('1')
  const [max, setMax] = useState('120')
  const [items, setItems] = useState('')
  const [busy, setBusy] = useState(false)
  const [savedList, setSavedList] = useState<PeopleListDoc | null>(null)
  const societies = useLiveList<SocietyListItem>(user ? `users/${user.uid}/societies` : null, [orderBy('joinedAt', 'desc')], user?.uid ?? '')
  const lists = useLiveList<PeopleListDoc>(user ? 'peopleLists' : null, [where('ownerUid', '==', user?.uid ?? '')], user?.uid ?? '')

  if (ready && !user) {
    return (
      <>
        <TopBar back="/" title="Новий збір" />
        <Page nav={false}>
          <div className="card stack center" style={{ alignItems: 'center' }}>
            <div className="avatar" style={{ width: 56, height: 56, borderRadius: 20 }}>
              <Icon name="lock" size={28} />
            </div>
            <h2>Спершу увійдіть</h2>
            <p className="muted">Збір привʼязується до вашого акаунта, щоб лише ви могли ним керувати.</p>
            <Link to="/login?next=/new" className="btn">Увійти</Link>
          </div>
        </Page>
      </>
    )
  }

  const kopiykas = !cover && amount.trim() ? parseUah(amount) : null
  const audience = (): AudienceInput | null => {
    if (audienceKind === 'range') return { kind: 'range', label: label.trim() || 'позиція', min: Number(min), max: Number(max) }
    if (audienceKind === 'list' && savedList) return mergePeopleIntoAudience(null, savedList.people, label.trim() || 'позиція')
    if (audienceKind === 'list') {
      const names = items.split('\n').map((s) => s.trim()).filter(Boolean)
      return { kind: 'list', label: label.trim() || 'позиція', items: names.map((name) => ({ name })) }
    }
    return null
  }
  const societyId = audienceKind === 'society' ? societyChoice || societies.items[0]?.sid || '' : ''
  const coverInvalid = coverUrl.trim() !== '' && !/^https:\/\/\S+$/i.test(coverUrl.trim())
  const valid = title.trim().length > 0 && (cover || amount.trim() === '' || (kopiykas !== null && kopiykas > 0)) && !coverInvalid && verified && (audienceKind !== 'society' || societyId !== '')

  const submit = async () => {
    setBusy(true)
    try {
      const { fid } = await api.fundraiserCreate({
        title: title.trim(),
        description: description.trim(),
        coverUrl: coverUrl.trim() || null,
        target: cover
          ? { amount: null, mode: reserve ? 'cover_reserve' : 'cover_expenses', onReach: 'continue' }
          : { amount: kopiykas, mode, onReach: autoclose ? 'autoclose' : 'continue' },
        deadlineAt: hasDeadline && deadline ? new Date(`${deadline}T23:59:59`).getTime() : null,
        audience: audienceKind === 'society' ? null : audience(),
        ...(societyId ? { societyId } : {}),
        methods: { cash: true, noncash: true },
      })
      toast.show('Збір створено', 'success')
      navigate(`/${fid}/manage`, { replace: true })
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <TopBar back="/" title="Новий збір" />
      <Page nav={false}>
        <div className="stack-lg">
          {!verified && user && (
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

          <TextField label="Назва збору" placeholder="Наприклад, «Ремонт даху»" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} autoFocus />
          <Switch checked={cover} onChange={setCover} label="Покрити витрати" description="Без цільової суми: показуємо, скільки докинути, щоб вийти на нуль" />
          {cover && <Switch checked={reserve} onChange={setReserve} label="Тримати запас під плани" description="Мінус вкрай небажаний: плани додаються після створення, у вкладці «Плани»" />}
          {cover && !reserve && audienceKind === 'society' && (
            <Banner tone="info" icon="users">
              Це буде спільний збір товариства: збір на товаристві, а не на вас. Кожен учасник сам додає свої витрати (за замовчуванням свою, але можна й за когось) і передає гроші конкретній людині: усе враховується в позиціях і в балансі товариства, окремого рахунку немає.
            </Banner>
          )}
          {!cover && <MoneyField label="Цільова сума, ₴ (необовʼязково)" value={amount} onChange={setAmount} hint="Можна залишити порожнім: тоді показуватиметься лише зібране" />}
          <Switch checked={hasDeadline} onChange={setHasDeadline} label="Є дедлайн" />
          {hasDeadline && <TextField label="Дедлайн" type="date" value={deadline} min={toInput(Date.now())} onChange={(event) => setDeadline(event.target.value)} />}

          <button type="button" className="row-between card" onClick={() => setMore((v) => !v)} aria-expanded={more} style={{ textAlign: 'left' }}>
            <div>
              <h3>Докладніше</h3>
              <p className="small muted">Опис, обкладинка, режим цілі, список учасників</p>
            </div>
            <motion.span animate={{ rotate: more ? 180 : 0 }}>
              <Icon name="chevron-down" />
            </motion.span>
          </button>

          <AnimatePresence initial={false}>
            {more && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden' }}>
                <div className="stack-lg" style={{ paddingBottom: 4 }}>
                  <TextArea label="Опис" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={4000} />
                  <TextField label="Обкладинка (посилання на фото)" hint="Лише https://. Фото ми не зберігаємо." value={coverUrl} onChange={(event) => setCoverUrl(event.target.value)} error={coverInvalid ? 'Потрібне посилання, що починається з https://' : null} inputMode="url" placeholder="https://" />
                  {kopiykas !== null && (
                    <>
                      <Segmented
                        label="Як рахувати прогрес"
                        value={mode}
                        options={[
                          { value: 'fixed', label: 'Усе зібране' },
                          { value: 'minus_expenses', label: 'Мінус витрати' },
                        ]}
                        onChange={setMode}
                      />
                      <Switch checked={autoclose} onChange={setAutoclose} label="Закрити збір при досягненні цілі" />
                    </>
                  )}
                  <Segmented
                    label="Для кого збір"
                    value={audienceKind}
                    options={[
                      { value: 'none', label: 'Для всіх' },
                      { value: 'range', label: 'Діапазон' },
                      { value: 'list', label: 'Список' },
                      ...(societies.items.length > 0 || presetSociety ? [{ value: 'society' as const, label: 'Товариство' }] : []),
                    ]}
                    onChange={setAudienceKind}
                  />
                  {audienceKind === 'society' && (
                    <>
                      <SelectField label="Товариство" value={societyId} onChange={(event) => setSocietyChoice(event.target.value)} hint="Склад збору береться зі складу товариства й оновлюється сам. Учасники отримують доступ до збору без коду з чека.">
                        {societies.items.map((item) => (
                          <option key={item.sid} value={item.sid}>
                            {item.title}
                          </option>
                        ))}
                      </SelectField>
                    </>
                  )}
                  {(audienceKind === 'range' || audienceKind === 'list') && <TextField label="Як називається позиція" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={40} />}
                  {audienceKind === 'range' && (
                    <div className="row">
                      <TextField label="Від" inputMode="numeric" value={min} onChange={(event) => setMin(event.target.value.replace(/\D/g, ''))} />
                      <TextField label="До" inputMode="numeric" value={max} onChange={(event) => setMax(event.target.value.replace(/\D/g, ''))} />
                    </div>
                  )}
                  {audienceKind === 'list' && savedList && (
                    <div className="card row-between">
                      <div style={{ minWidth: 0 }}>
                        <strong className="truncate">Список «{savedList.title}»</strong>
                        <div className="small muted">
                          {savedList.people.length} {plural(savedList.people.length, ['людина', 'людини', 'людей'])}
                        </div>
                      </div>
                      <Button size="sm" variant="secondary" onClick={() => setSavedList(null)}>
                        Змінити
                      </Button>
                    </div>
                  )}
                  {audienceKind === 'list' && !savedList && lists.items.length > 0 && (
                    <div className="stack" style={{ gap: 8 }}>
                      <span className="label">Зі збереженого списку</span>
                      <SavedListChooser lists={lists.items} onPick={setSavedList} />
                    </div>
                  )}
                  {audienceKind === 'list' && !savedList && <TextArea label="Або позиції вручну (кожна з нового рядка)" value={items} onChange={(event) => setItems(event.target.value)} rows={5} />}
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <Button block loading={busy} disabled={!valid} onClick={() => void submit()}>
            Створити збір
          </Button>
          <p className="small muted center">Решту (способи внесення, видимість, Telegram) можна налаштувати після створення.</p>
        </div>
      </Page>
    </>
  )
}
