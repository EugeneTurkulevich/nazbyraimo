import { motion } from 'motion/react'
import { useMemo, useState } from 'react'
import { audienceItems, type Audience, type AudienceItem, type Donor } from '@zbyraika/shared'
import { DONOR_LABELS } from '../i18n/uk'
import { TextField } from './Inputs'
import { Icon } from './Icon'
import { Segmented } from './Inputs'
import { NewMember } from './NewMember'

export interface DonorValue {
  donor: Donor
  participantKey: string | null
  participantName: string
}

export const emptyDonor: DonorValue = { donor: 'unknown', participantKey: null, participantName: '' }

/** Чи вибір донора заповнений достатньо для збереження. */
export function donorValid(value: DonorValue, audience: Audience | null): boolean {
  if (value.donor === 'unknown') return true
  return audience ? value.participantKey !== null : value.participantName.trim().length > 0
}

const MAX_SHOWN = 48

interface ParticipantPickerProps {
  audience: Audience
  value: string | null
  onChange: (key: string) => void
  /** Збір на товариство: дозволяє додати нового члена прямо тут. */
  societyId?: string | null
}

/** Пошук і вибір позиції зі словника (квартира, відділ, людина). */
export function ParticipantPicker({ audience, value, onChange, societyId }: ParticipantPickerProps) {
  const [search, setSearch] = useState('')
  // Щойно доданий новий член, поки склад збору ще не оновився з сервера.
  const [added, setAdded] = useState<AudienceItem[]>([])
  const items = useMemo(() => {
    const base = audienceItems(audience)
    return [...base, ...added.filter((member) => !base.some((item) => item.key === member.key))]
  }, [audience, added])
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return q ? items.filter((item) => item.name.toLowerCase().includes(q) || item.key === q) : items
  }, [items, search])
  const shown = filtered.slice(0, MAX_SHOWN)

  return (
    <div className="stack">
      <div style={{ position: 'relative' }}>
        <TextField placeholder={`Пошук: ${audience.label}`} value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Пошук учасника" inputMode={audience.kind === 'range' ? 'numeric' : 'text'} />
        <Icon name="search" size={18} style={{ position: 'absolute', right: 16, top: 17, color: 'var(--text-3)' }} />
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, maxHeight: 180, overflowY: 'auto' }} role="listbox" aria-label="Учасники">
        {shown.map((item) => {
          const selected = item.key === value
          return (
            <motion.button
              key={item.key}
              type="button"
              role="option"
              aria-selected={selected}
              onClick={() => onChange(item.key)}
              whileTap={{ scale: 0.94 }}
              className="chip"
              style={{
                minHeight: 40,
                padding: '0 14px',
                fontSize: 14.5,
                background: selected ? 'var(--primary)' : 'var(--surface-2)',
                color: selected ? 'var(--on-primary)' : 'var(--text)',
              }}
            >
              {audience.kind === 'range' ? item.key : item.name}
            </motion.button>
          )
        })}
        {filtered.length === 0 && <span className="small muted">Нічого не знайдено</span>}
      </div>
      {filtered.length > MAX_SHOWN && <div className="field-hint">Показано {MAX_SHOWN} із {filtered.length}. Уточніть пошук.</div>}
      {societyId && (
        <NewMember
          societyId={societyId}
          onAdded={(member) => {
            setAdded((current) => [...current, member])
            onChange(member.key)
          }}
        />
      )}
    </div>
  )
}

interface DonorPickerProps {
  audience: Audience | null
  value: DonorValue
  onChange: (value: DonorValue) => void
  /** Для підтвердження платежів з банки «Невідомо» теж допустимо (за замовчуванням). */
  allowUnknown?: boolean
  /** Періодичні збори не приймають приховані внески (за замовчуванням дозволено). */
  allowHidden?: boolean
  /** Збір на товариство: у списку зʼявляється «Новий член товариства». */
  societyId?: string | null
}

/** Вибір «хто вніс»: вказати / невідомо / відомо, але не показувати. */
export function DonorPicker({ audience, value, onChange, allowUnknown = true, allowHidden = true, societyId }: DonorPickerProps) {
  const donors = (['known', 'unknown', 'hidden'] as const).filter((donor) => (allowUnknown || donor !== 'unknown') && (allowHidden || donor !== 'hidden'))
  const options = donors.map((donor) => ({
    value: donor,
    label: donor === 'known' ? 'Вказати' : donor === 'unknown' ? 'Невідомо' : 'Приховати',
  }))
  return (
    <div className="stack">
      <Segmented label="Хто вніс" value={value.donor} options={options} onChange={(donor) => onChange({ ...value, donor })} />
      <div className="field-hint">{DONOR_LABELS[value.donor]}</div>
      {value.donor !== 'unknown' &&
        (audience ? (
          <ParticipantPicker audience={audience} value={value.participantKey} societyId={societyId} onChange={(participantKey) => onChange({ ...value, participantKey })} />
        ) : (
          <TextField label="Імʼя" placeholder="Наприклад, Іван Петренко" value={value.participantName} onChange={(event) => onChange({ ...value, participantName: event.target.value })} maxLength={80} />
        ))}
    </div>
  )
}
