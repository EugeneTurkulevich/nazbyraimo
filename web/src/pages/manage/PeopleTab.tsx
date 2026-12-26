import { orderBy, where } from 'firebase/firestore'
import { useMemo, useState } from 'react'
import { audienceItems, type FundraiserDoc, type MemberDoc } from '@zbyraika/shared'
import { api } from '../../api'
import { formatDate, initials } from '../../lib/format'
import { useLiveList } from '../../lib/useDoc'
import { useToast } from '../../state/ToastContext'
import { Button, ConfirmButton } from '../../ui/Button'
import { Chip, Empty, Skeleton } from '../../ui/Feedback'
import { Icon } from '../../ui/Icon'
import { TextField } from '../../ui/Inputs'
import { ParticipantPicker } from '../../ui/DonorPicker'
import { ProgressBar } from '../../ui/Numbers'
import { Sheet } from '../../ui/Sheet'
import { VotesPanel } from '../votes/VotesPanel'
import { PeriodicAdmin } from './PeriodicAdmin'

function AssignSheet({ member, f, onClose }: { member: MemberDoc | null; f: FundraiserDoc; onClose: () => void }) {
  const toast = useToast()
  const [key, setKey] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  const save = (clear: boolean) => {
    if (!member) return
    setBusy(true)
    api
      .memberAssign({ fid: f.id, uid: member.uid, participantKey: clear ? null : key, participantName: clear ? null : f.audience ? null : name.trim() })
      .then(() => {
        toast.show(clear ? 'Відвʼязано' : 'Привʼязано', 'success')
        onClose()
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={member !== null} onClose={onClose} title={member ? `Привʼязати: ${member.displayName}` : 'Привʼязати'}>
      <div className="stack-lg">
        <p className="muted">Акаунт учасника привʼязується до позиції в списку вручну. Так він побачить «Ваш внесок».</p>
        {f.audience ? (
          <ParticipantPicker audience={f.audience} value={key} onChange={setKey} />
        ) : (
          <TextField label="Імʼя" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
        )}
        <Button block loading={busy} disabled={f.audience ? key === null : !name.trim()} onClick={() => save(false)}>
          Привʼязати
        </Button>
        {member?.participant && (
          <Button block variant="secondary" onClick={() => save(true)}>
            Відвʼязати від «{member.participant.name}»
          </Button>
        )}
      </div>
    </Sheet>
  )
}

export function PeopleTab({ f, uid }: { f: FundraiserDoc; uid: string }) {
  const toast = useToast()
  const members = useLiveList<MemberDoc>(`fundraisers/${f.id}/members`, [where('ownerUid', '==', uid), orderBy('joinedAt', 'desc')], f.id)
  const [assign, setAssign] = useState<MemberDoc | null>(null)

  const status = useMemo(() => {
    if (!f.audience) return null
    const items = audienceItems(f.audience)
    const paid = items.filter((item) => {
      const entry = f.totals.byKey[item.key]
      return entry && entry.shown + entry.hidden > 0
    })
    const unpaid = items.filter((item) => !paid.includes(item))
    return { total: items.length, paid: paid.length, unpaid, voluntary: f.audience.kind === 'range' }
  }, [f.audience, f.totals.byKey])

  return (
    <div className="stack-lg">
      {f.recurring && <PeriodicAdmin f={f} />}

      {status && f.audience && !f.recurring && (
        <section className="card stack">
          <div className="row-between">
            <h2>{status.voluntary ? 'Хто бере участь' : 'Хто здав'}</h2>
            <strong className="num">{status.paid} з {status.total}</strong>
          </div>
          <ProgressBar percent={(status.paid / Math.max(1, status.total)) * 100} onSurface label="Здали" />
          {status.voluntary ? (
            <p className="field-hint">Внесок у діапазоні бажаний, але не обовʼязковий, тому списку «ще не здали» немає.</p>
          ) : status.unpaid.length > 0 ? (
            <>
              <div className="label">Ще не здали ({status.unpaid.length})</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, maxHeight: 200, overflowY: 'auto' }}>
                {status.unpaid.slice(0, 200).map((p) => (
                  <span key={p.key} className="chip">{f.audience?.kind === 'range' ? p.key : p.name}</span>
                ))}
              </div>
            </>
          ) : (
            <Chip tone="success" icon="check">Усі здали</Chip>
          )}
          {!status.voluntary && <p className="field-hint">Хто бачить цей список ще, налаштовується у вкладці «Налаштування» (за замовчуванням ніхто, окрім вас).</p>}
        </section>
      )}

      <section className="stack" aria-labelledby="members-title">
        <div className="row-between">
          <h2 id="members-title">Акаунти учасників</h2>
          <Chip>{members.items.length}</Chip>
        </div>
        <p className="muted small">Люди, які приєднались за кодом із чека, і учасники товариства, на яке призначено збір. Вони бачать те, що ви відкрили для учасників.</p>
        {members.loading ? (
          <Skeleton height={64} radius={16} />
        ) : members.items.length === 0 ? (
          <div className="card">
            <Empty icon="users" title="Поки нікого" text="Після внеску передайте людині чек із кодом: за ним вона приєднається до збору." />
          </div>
        ) : (
          <div className="card card-flush list">
            {members.items.map((m) => (
              <div key={m.uid} className="list-row" style={{ flexWrap: 'wrap' }}>
                <div className="avatar">{initials(m.displayName)}</div>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="truncate" style={{ fontWeight: 650 }}>{m.displayName}</div>
                  <div className="small muted">
                    {m.participant ? m.participant.name : 'Не привʼязано'} · з {formatDate(m.joinedAt)}
                  </div>
                </div>
                {m.viaSociety ? (
                  <Chip tone="info">через товариство</Chip>
                ) : (
                  <>
                    <Button size="sm" variant="secondary" onClick={() => setAssign(m)}>
                      <Icon name="link" size={16} />
                    </Button>
                    <ConfirmButton
                      size="sm"
                      label="Відкликати"
                      confirmLabel="Точно?"
                      onConfirm={() =>
                        void api
                          .memberRevoke({ fid: f.id, uid: m.uid })
                          .then(() => toast.show('Доступ відкликано'))
                          .catch(toast.error)
                      }
                    />
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {f.audience?.kind === 'list' && f.status !== 'deleted' && (
        <VotesPanel
          hostId={f.id}
          uid={uid}
          voterCount={f.audience.items.length + 1}
          hostLabel="У цьому зборі"
          intro="Запропонуйте покупку з сумою: самі голосують лише ті, хто вже приєднався до збору й привʼязаний до позиції, а за решту ви відмічаєте вручну. Після закриття одним кліком створюється збір на тих, хто погодився, із сумою порівну."
        />
      )}

      <AssignSheet member={assign} f={f} onClose={() => setAssign(null)} />
    </div>
  )
}
