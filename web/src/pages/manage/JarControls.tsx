import { useEffect, useState } from 'react'
import { formatUah, jarLink, type JarConfig, type Level } from '@zbyraika/shared'
import { api, type MonobankJar } from '../../api'
import { LEVEL_LABELS } from '../../i18n/uk'
import { invalidateDoc } from '../../lib/useDoc'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { Banner, Chip } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { Segmented, TextField } from '../../ui/Inputs'
import { Sheet } from '../../ui/Sheet'

/** Куди підключено банку: до збору (рівні показу - усім/учасникам/нікому) чи до колекції (усім/нікому). */
export interface JarTarget {
  kind: 'fundraiser' | 'collection'
  id: string
  jars: JarConfig[]
}

const LEVELS: Record<JarTarget['kind'], Level[]> = {
  fundraiser: ['hidden', 'participants', 'public'],
  collection: ['hidden', 'public'],
}

const viewPaths = (target: JarTarget) =>
  target.kind === 'fundraiser'
    ? [`fundraisers/${target.id}/views/public`, `fundraisers/${target.id}/views/participants`]
    : [`collections/${target.id}/views/public`]

/** Кому показувати посилання на поповнення банки (за замовчуванням нікому). */
function JarShow({ target, jar }: { target: JarTarget; jar: JarConfig }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const current = jar.show ?? 'hidden'

  const change = (show: Level) => {
    if (busy) return
    setBusy(true)
    const request =
      target.kind === 'fundraiser'
        ? api.jarSetShow({ fid: target.id, jarId: jar.jarId, show })
        : api.collectionJarShow({ cid: target.id, jarId: jar.jarId, show: show === 'public' ? 'public' : 'hidden' })
    request
      .then(() => {
        invalidateDoc(...viewPaths(target))
        toast.show(show === 'hidden' ? 'Посилання на банку приховано' : 'Посилання на банку показується', 'success')
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <div className="stack" style={{ width: '100%', gap: 6 }}>
      <Segmented
        label="Показувати посилання на банку"
        value={current}
        options={LEVELS[target.kind].map((level) => ({ value: level, label: LEVEL_LABELS[level] }))}
        onChange={change}
      />
      {current !== 'hidden' && jar.sendId && (
        <a className="small muted truncate" href={jarLink(jar.sendId)} target="_blank" rel="noopener noreferrer">
          {jarLink(jar.sendId)}
        </a>
      )}
    </div>
  )
}

function JarSheet({ open, onClose, target }: { open: boolean; onClose: () => void; target: JarTarget }) {
  const toast = useToast()
  const [token, setToken] = useState('')
  const [jars, setJars] = useState<MonobankJar[] | null>(null)
  const [jarId, setJarId] = useState<string | null>(null)
  const [mode, setMode] = useState<'fromNow' | 'withHistory'>('fromNow')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) {
      setToken('')
      setJars(null)
      setJarId(null)
      setMode('fromNow')
    }
  }, [open])

  const load = () => {
    setBusy(true)
    api
      .jarList({ token: token.trim() })
      .then((r) => {
        setJars(r.jars)
        if (r.jars.length === 0) toast.show('У цьому акаунті немає гривневих банок', 'error')
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  const connect = () => {
    if (!jarId) return
    setBusy(true)
    const request =
      target.kind === 'fundraiser'
        ? api.jarAdd({ fid: target.id, token: token.trim(), jarId, mode })
        : api.collectionJarAdd({ cid: target.id, token: token.trim(), jarId, mode })
    request
      .then(() => {
        toast.show('Банку підключено. Перша перевірка буде за хвилину-дві', 'success')
        onClose()
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={open} onClose={onClose} title="Підключити банку monobank">
      <div className="stack-lg">
        {jars === null ? (
          <>
            <p className="muted">Токен дає доступ лише до читання. Він зберігається зашифрованим на сервері й ніколи не показується іншим. Отримати його можна на <a href="https://api.monobank.ua/" target="_blank" rel="noopener noreferrer">api.monobank.ua</a>.</p>
            <Banner tone="info">Персональний токен monobank бачить усі ваші рахунки лише для читання. Ми використовуємо його тільки для банки, яку ви оберете.</Banner>
            <TextField label="Токен monobank" type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Вставте токен" />
            <Button block loading={busy} disabled={token.trim().length < 10} onClick={load}>
              Показати мої банки
            </Button>
          </>
        ) : (
          <>
            <div className="stack" role="radiogroup" aria-label="Банки">
              {jars.map((jar) => {
                const already = target.jars.some((j) => j.jarId === jar.id)
                return (
                  <button key={jar.id} type="button" role="radio" aria-checked={jarId === jar.id} className="card row-between" onClick={() => setJarId(jar.id)} style={{ textAlign: 'left', borderColor: jarId === jar.id ? 'var(--primary)' : undefined, boxShadow: jarId === jar.id ? '0 0 0 3px color-mix(in srgb, var(--primary) 20%, transparent)' : undefined }}>
                    <div className="row">
                      <div className="avatar">
                        <Icon name="jar" />
                      </div>
                      <div>
                        <div style={{ fontWeight: 700 }}>{jar.title}</div>
                        <div className="small muted">Зараз у банці: {formatUah(jar.balance)}</div>
                      </div>
                    </div>
                    {already && <Chip tone="info">підключена</Chip>}
                  </button>
                )
              })}
            </div>
            <Segmented
              label="Що рахувати"
              value={mode}
              options={[
                { value: 'fromNow', label: 'Відтепер' },
                { value: 'withHistory', label: 'З історією' },
              ]}
              onChange={setMode}
            />
            <p className="field-hint">
              {mode === 'fromNow'
                ? 'Тільки нові поповнення, що надійдуть після підключення.'
                : target.kind === 'fundraiser'
                  ? 'Також підтягнемо наявні транзакції банки від початку збору (не раніше року).'
                  : 'Також підтягнемо наявні транзакції банки за останній рік: усі вони потраплять у «нерозібране».'}
            </p>
            <Button block loading={busy} disabled={!jarId} onClick={connect}>
              Підключити
            </Button>
          </>
        )}
      </div>
    </Sheet>
  )
}

/** Банки monobank збору чи колекції: підключення, показ посилання, відключення. */
export function JarsPanel({ target }: { target: JarTarget }) {
  const toast = useToast()
  const [jarOpen, setJarOpen] = useState(false)
  const collection = target.kind === 'collection'

  return (
    <>
      <div className="row-between">
        <div>
          <h3>Банки monobank</h3>
          <p className="small muted">
            {collection ? 'Операції зʼявляються в «нерозібраному» колекції, звідти їх розподіляють між зборами' : 'Поповнення зʼявляються автоматично, раз на 30 хвилин'}
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => setJarOpen(true)}>
          <Icon name="plus" size={18} /> Банка
        </Button>
      </div>
      {target.jars.length === 0 ? (
        <p className="muted small">
          {collection ? 'Банки не підключено. Одна банка може бути лише в одному місці: у збору або в колекції.' : 'Банки не підключено. Банки інших банків ведіть вручну як «Безготівка».'}
        </p>
      ) : (
        <div className="list">
          {target.jars.map((jar) => (
            <div key={jar.jarId} className="row-between" style={{ padding: '10px 0', flexWrap: 'wrap' }}>
              <div className="row" style={{ minWidth: 0 }}>
                <div className="avatar">
                  <Icon name="jar" />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div className="truncate" style={{ fontWeight: 650 }}>{jar.title}</div>
                  <div className="small muted">кожні {jar.pollMinutes} хв</div>
                </div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                {jar.error === 'token' && <Chip tone="danger">токен не прийнято</Chip>}
                {jar.error === 'unknown' && <Chip tone="warning">збій опитування</Chip>}
                {jar.error === 'token' && (
                  <Button size="sm" variant="secondary" onClick={() => setJarOpen(true)}>
                    Оновити токен
                  </Button>
                )}
                <ConfirmButton
                  size="sm"
                  label={<Icon name="trash" size={18} />}
                  confirmLabel="Точно?"
                  aria-label="Відключити банку"
                  onConfirm={() =>
                    void (collection ? api.collectionJarRemove({ cid: target.id, jarId: jar.jarId }) : api.jarRemove({ fid: target.id, jarId: jar.jarId }))
                      .then(() => toast.show('Банку відключено'))
                      .catch(toast.error)
                  }
                />
              </div>
              <JarShow target={target} jar={jar} />
            </div>
          ))}
        </div>
      )}
      <JarSheet open={jarOpen} onClose={() => setJarOpen(false)} target={target} />
    </>
  )
}
