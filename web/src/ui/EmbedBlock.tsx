import { useState } from 'react'
import { DEFAULT_EMBED, EMBED_ME, embedSnippet, embedUrl, type EmbedOptions, type EmbedTheme } from '../lib/embed'
import { copyText } from '../lib/share'
import { useToast } from '../state/ToastContext'
import { Button } from './Button'
import { Icon } from './Icon'
import { Segmented, Switch, TextArea, TextField } from './Inputs'

const THEMES: { value: EmbedTheme; label: string }[] = [
  { value: 'auto', label: 'Авто' },
  { value: 'light', label: 'Світла' },
  { value: 'dark', label: 'Темна' },
]

/**
 * Генератор коду для вбудовування віджета на сторонній сайт (`IDEAS.md`, п. 25). Віджет показує те, що збір чи
 * колекція показують публічно; усі посилання в ньому відкриваються в новому вікні. Віджет «Де я учасник»
 * (`me`) універсальний: кожен залогінений відвідувач бачить свій список.
 */
export function EmbedBlock({ target, title }: { target: string; title: string }) {
  const toast = useToast()
  const [options, setOptions] = useState<EmbedOptions>(DEFAULT_EMBED)
  const [height, setHeight] = useState(String(DEFAULT_EMBED.height))
  const isMe = target === EMBED_ME
  const origin = window.location.origin

  const applied: EmbedOptions = { ...options, height: Number(height) > 0 ? Number(height) : DEFAULT_EMBED.height }
  const snippet = embedSnippet(origin, target, title, applied)
  const previewHeight = Math.min(Math.max(applied.height, 160), 480)

  return (
    <div className="stack-lg">
      <p className="muted small">
        {isMe
          ? 'Один віджет для всіх: кожен відвідувач порталу, який увійшов у Збирайку, побачить тут свій список «Де я учасник»; решта - плашку «Ви не авторизовані» з входом.'
          : 'Віджет показує те, що ця сторінка показує всім. Усі посилання в ньому відкриваються в новому вікні.'}
      </p>

      <Segmented label="Тема" value={options.theme} options={THEMES} onChange={(theme) => setOptions((prev) => ({ ...prev, theme }))} />
      {!isMe && <Switch checked={options.compact} onChange={(compact) => setOptions((prev) => ({ ...prev, compact }))} label="Компактний вигляд" description="Без обкладинки й опису" />}
      <Switch checked={options.autoHeight} onChange={(autoHeight) => setOptions((prev) => ({ ...prev, autoHeight }))} label="Підганяти висоту під вміст" description="Додає маленький скрипт embed.js: висота iframe змінюється сама" />
      <TextField label="Висота, px" inputMode="numeric" value={height} onChange={(event) => setHeight(event.target.value.replace(/\D/g, ''))} hint="Початкова висота; з автопідгонкою далі змінюється сама" />

      <TextArea label="Код для вставки" readOnly rows={4} value={snippet} onFocus={(event) => event.currentTarget.select()} style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13 }} />
      <Button
        block
        variant="secondary"
        onClick={() => void copyText(snippet).then((ok) => toast.show(ok ? 'Код скопійовано' : 'Не вдалося скопіювати', ok ? 'success' : 'error'))}
      >
        <Icon name="copy" size={18} /> Копіювати код
      </Button>

      <div className="stack" style={{ gap: 6 }}>
        <span className="label">Як це виглядатиме</span>
        <iframe
          key={embedUrl(origin, target, applied)}
          src={embedUrl(origin, target, applied)}
          title="Попередній перегляд віджета"
          loading="lazy"
          style={{ width: '100%', height: previewHeight, border: '1px dashed var(--border)', borderRadius: 16, background: 'transparent' }}
        />
      </div>
    </div>
  )
}
