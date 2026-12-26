import { motion } from 'motion/react'
import { where } from 'firebase/firestore'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import type { PeopleListDoc } from '@zbyraika/shared'
import { api } from '../api'
import { plural } from '../lib/format'
import { useLiveList } from '../lib/useDoc'
import { useAuth } from '../state/AuthContext'
import { useToast } from '../state/ToastContext'
import { Button, ConfirmButton } from '../ui/Button'
import { Empty, Skeleton } from '../ui/Feedback'
import { Icon } from '../ui/Icon'
import { TextArea, TextField } from '../ui/Inputs'
import { BottomNav, Page, TopBar, listContainer, listItem } from '../ui/Layout'
import { Sheet } from '../ui/Sheet'

interface Row {
  /** Ключ наявної людини (зберігається при перейменуванні); нові - без ключа. */
  key?: string
  name: string
}

function ListSheet({ target, onClose }: { target: PeopleListDoc | 'new' | null; onClose: () => void }) {
  const toast = useToast()
  const [title, setTitle] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [bulk, setBulk] = useState('')
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null)

  useEffect(() => {
    if (target === null) return
    setBulk('')
    if (target === 'new') {
      setTitle('')
      setRows([])
    } else {
      setTitle(target.title)
      setRows(target.people.map((person) => ({ key: person.key, name: person.name })))
    }
  }, [target])

  const addBulk = () => {
    const names = bulk.split('\n').map((line) => line.trim()).filter(Boolean)
    if (names.length === 0) return
    setRows((current) => [...current, ...names.map((name) => ({ name }))])
    setBulk('')
  }

  const people = rows.map((row) => ({ ...row, name: row.name.trim() })).filter((row) => row.name !== '')
  const existing = target !== null && target !== 'new' ? target : null
  const valid = title.trim().length > 0

  const save = () => {
    // Люди, додані в полі «кілька людей», але ще не підтверджені кнопкою, теж потрапляють у список.
    const pending = bulk.split('\n').map((line) => line.trim()).filter(Boolean).map((name) => ({ name }))
    setBusy('save')
    api
      .peopleListSave({ ...(existing ? { id: existing.id } : {}), title: title.trim(), people: [...people, ...pending] })
      .then(() => {
        toast.show('Список збережено', 'success')
        onClose()
      })
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  const remove = () => {
    if (!existing) return
    setBusy('delete')
    api
      .peopleListDelete({ id: existing.id })
      .then(() => {
        toast.show('Список видалено')
        onClose()
      })
      .catch(toast.error)
      .finally(() => setBusy(null))
  }

  return (
    <Sheet open={target !== null} onClose={onClose} title={existing ? 'Список людей' : 'Новий список'}>
      <div className="stack-lg">
        <TextField label="Назва списку" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={80} placeholder="Наприклад, «Колеги»" autoFocus />
        {rows.length > 0 && (
          <div className="stack" style={{ gap: 8 }}>
            <span className="label">
              Люди ({rows.length})
            </span>
            {rows.map((row, index) => (
              <div key={row.key ?? `new-${index}`} className="row" style={{ gap: 8 }}>
                <div className="grow">
                  <TextField
                    aria-label={`Людина ${index + 1}`}
                    value={row.name}
                    onChange={(event) => setRows((current) => current.map((r, i) => (i === index ? { ...r, name: event.target.value } : r)))}
                    maxLength={80}
                  />
                </div>
                <Button size="sm" variant="secondary" aria-label="Прибрати зі списку" onClick={() => setRows((current) => current.filter((_, i) => i !== index))}>
                  <Icon name="close" size={18} />
                </Button>
              </div>
            ))}
          </div>
        )}
        <TextArea label="Додати людей" hint="Кожна людина з нового рядка" value={bulk} onChange={(event) => setBulk(event.target.value)} rows={3} />
        <Button variant="secondary" disabled={bulk.trim() === ''} onClick={addBulk}>
          <Icon name="plus" size={18} /> Додати до списку
        </Button>
        <Button block loading={busy === 'save'} disabled={!valid} onClick={save}>
          Зберегти
        </Button>
        {existing && <ConfirmButton block label="Видалити список" loading={busy === 'delete'} onConfirm={remove} />}
        {existing && <p className="field-hint">Збори, до яких список уже застосовано, зберігають власні копії людей.</p>}
      </div>
    </Sheet>
  )
}

export function PeopleListsPage() {
  const { user, ready } = useAuth()
  const lists = useLiveList<PeopleListDoc>(user ? 'peopleLists' : null, [where('ownerUid', '==', user?.uid ?? '')], user?.uid ?? '')
  const [target, setTarget] = useState<PeopleListDoc | 'new' | null>(null)
  const sorted = [...lists.items].sort((a, b) => a.title.localeCompare(b.title, 'uk'))

  if (ready && !user) {
    return (
      <>
        <TopBar back="/me" title="Списки людей" />
        <Page nav={false}>
          <Empty icon="users" title="Спершу увійдіть" action={<Link to="/login?next=/lists" className="btn">Увійти</Link>} />
        </Page>
      </>
    )
  }

  return (
    <>
      <TopBar back="/me" title="Списки людей" />
      <Page nav={false}>
        <div className="stack-lg">
          <section className="card stack">
            <div className="row-between">
              <h2>Мої списки</h2>
              <Button size="sm" onClick={() => setTarget('new')}>
                <Icon name="plus" size={18} /> Створити
              </Button>
            </div>
            <p className="muted small">
              Збережені списки людей для ваших зборів. Застосуйте список до збору, і кожна людина матиме однаковий ідентифікатор у всіх таких зборах: тоді внесок від неї можна розподілити між ними одним записом.
            </p>
          </section>

          {lists.loading ? (
            <Skeleton height={72} radius={20} />
          ) : sorted.length === 0 ? (
            <Empty icon="users" title="Списків ще немає" text="Створіть список, наприклад «Колеги», і застосовуйте його до своїх зборів." />
          ) : (
            <motion.div className="stack" variants={listContainer} initial="hidden" animate="show">
              {sorted.map((list) => (
                <motion.button key={list.id} type="button" className="card row-between" variants={listItem} onClick={() => setTarget(list)} style={{ textAlign: 'left' }}>
                  <div style={{ minWidth: 0 }}>
                    <h3 className="truncate">{list.title}</h3>
                    <div className="small muted">
                      {list.people.length} {plural(list.people.length, ['людина', 'людини', 'людей'])}
                    </div>
                  </div>
                  <Icon name="chevron-right" className="faint" />
                </motion.button>
              ))}
            </motion.div>
          )}
        </div>
      </Page>
      <ListSheet target={target} onClose={() => setTarget(null)} />
    </>
  )
}
