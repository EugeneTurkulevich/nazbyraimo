import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { VOTE_MAX_MS, VOTE_MIN_MS, parseUah } from '@zbyraika/shared'
import { api } from '../../api'
import { formatDateTime } from '../../lib/format'
import { useNow } from '../../lib/useNow'
import { useToast } from '../../state/ToastContext'
import { Button } from '../../ui/Button'
import { MoneyField, Segmented, TextArea, TextField } from '../../ui/Inputs'
import { Sheet } from '../../ui/Sheet'

type Preset = '1h' | '1d' | '3d' | 'custom'

const PRESET_MS: Record<Exclude<Preset, 'custom'>, number> = {
  '1h': 3_600_000,
  '1d': 86_400_000,
  '3d': 3 * 86_400_000,
}

interface Props {
  open: boolean
  onClose: () => void
  /** Господар голосування: товариство або збір зі списком. */
  hostId: string
  /** Скільки людей голосуватиме (для підказки). */
  voterCount: number
  hostLabel: string
}

/**
 * Нове голосування «така-то сума за таке-то»: що, скільки і до якого часу. Голос автора «беру участь» ставиться
 * автоматично, решта голосує до закриття; відсутній голос вважається «не беру участі».
 */
export function VoteSheet({ open, onClose, hostId, voterCount, hostLabel }: Props) {
  const toast = useToast()
  const navigate = useNavigate()
  const now = useNow(30_000)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [total, setTotal] = useState('')
  const [preset, setPreset] = useState<Preset>('1d')
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setTitle('')
    setDescription('')
    setTotal('')
    setPreset('1d')
    setCustom('')
  }, [open])

  const totalKop = parseUah(total)
  const closesAt = preset === 'custom' ? (custom ? new Date(custom).getTime() : null) : now + PRESET_MS[preset]
  const timeError =
    closesAt === null || Number.isNaN(closesAt)
      ? null
      : closesAt - now < VOTE_MIN_MS
        ? 'Голосування має тривати щонайменше хвилину'
        : closesAt - now > VOTE_MAX_MS
          ? 'Голосування може тривати не довше 60 днів'
          : null
  const valid = title.trim() !== '' && totalKop !== null && totalKop > 0 && closesAt !== null && !Number.isNaN(closesAt) && timeError === null

  const submit = () => {
    if (totalKop === null) return
    // Для готових строків рахуємо від моменту натискання, а не від відкриття форми.
    const end = preset === 'custom' ? (closesAt as number) : Date.now() + PRESET_MS[preset]
    setBusy(true)
    api
      .voteCreate({ hostId, title: title.trim(), description: description.trim(), total: totalKop, closesAt: end })
      .then(({ vid }) => {
        toast.show('Голосування створено. Учасники побачать його у своїх сповіщеннях', 'success')
        onClose()
        navigate(`/vote/${hostId}/${vid}`)
      })
      .catch(toast.error)
      .finally(() => setBusy(false))
  }

  return (
    <Sheet open={open} onClose={onClose} title="Нове голосування">
      <div className="stack-lg">
        <p className="muted small">
          Опишіть, що потрібно й скільки це коштує. {hostLabel}: голосують {voterCount}. Ваш голос «беру участь» додасться сам; хто не встигне проголосувати до закриття, вважається «не беру участі». Збір на тих, хто
          погодився, ви створите одним кліком, сума поділиться порівну.
        </p>
        <TextField label="За що збираємо" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} autoFocus />
        <MoneyField label="Загальна сума, ₴" value={total} onChange={setTotal} />
        <TextArea label="Подробиці (необовʼязково)" value={description} onChange={(event) => setDescription(event.target.value)} rows={3} maxLength={1000} />
        <Segmented
          label="Час на рішення"
          value={preset}
          options={[
            { value: '1h', label: '1 год' },
            { value: '1d', label: '1 доба' },
            { value: '3d', label: '3 доби' },
            { value: 'custom', label: 'Свій' },
          ]}
          onChange={setPreset}
        />
        {preset === 'custom' ? (
          <TextField label="Голосування закриється" type="datetime-local" value={custom} onChange={(event) => setCustom(event.target.value)} error={timeError ?? undefined} />
        ) : (
          <p className="field-hint">Закриється {formatDateTime(now + PRESET_MS[preset])}.</p>
        )}
        <Button block loading={busy} disabled={!valid} onClick={submit}>
          Почати голосування
        </Button>
      </div>
    </Sheet>
  )
}
