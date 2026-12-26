import { motion } from 'motion/react'
import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'

interface FieldProps {
  label?: string
  hint?: ReactNode
  error?: string | null
}

type TextFieldProps = FieldProps & InputHTMLAttributes<HTMLInputElement>

export function TextField({ label, hint, error, className, id, ...rest }: TextFieldProps) {
  const auto = useId()
  const fieldId = id ?? auto
  return (
    <div className="field">
      {label && <label htmlFor={fieldId}>{label}</label>}
      <input id={fieldId} className={`input ${className ?? ''}`} aria-invalid={error ? true : undefined} aria-describedby={error ? `${fieldId}-e` : hint ? `${fieldId}-h` : undefined} {...rest} />
      {error ? (
        <div className="field-error" id={`${fieldId}-e`} role="alert">
          {error}
        </div>
      ) : (
        hint && (
          <div className="field-hint" id={`${fieldId}-h`}>
            {hint}
          </div>
        )
      )}
    </div>
  )
}

type TextAreaProps = FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>

export function TextArea({ label, hint, error, className, id, ...rest }: TextAreaProps) {
  const auto = useId()
  const fieldId = id ?? auto
  return (
    <div className="field">
      {label && <label htmlFor={fieldId}>{label}</label>}
      <textarea id={fieldId} className={`textarea ${className ?? ''}`} aria-invalid={error ? true : undefined} {...rest} />
      {error ? <div className="field-error">{error}</div> : hint && <div className="field-hint">{hint}</div>}
    </div>
  )
}

type SelectFieldProps = FieldProps & SelectHTMLAttributes<HTMLSelectElement>

export function SelectField({ label, hint, error, className, id, children, ...rest }: SelectFieldProps) {
  const auto = useId()
  const fieldId = id ?? auto
  return (
    <div className="field">
      {label && <label htmlFor={fieldId}>{label}</label>}
      <select id={fieldId} className={`select ${className ?? ''}`} {...rest}>
        {children}
      </select>
      {error ? <div className="field-error">{error}</div> : hint && <div className="field-hint">{hint}</div>}
    </div>
  )
}

interface SegmentedProps<T extends string> {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  label?: string
}

/** Сегментований перемикач з плавним індикатором, що перетікає між варіантами. */
export function Segmented<T extends string>({ value, options, onChange, label }: SegmentedProps<T>) {
  const id = useId()
  return (
    <div className="field">
      {label && <span className="label">{label}</span>}
      <div className="segmented" role="group" aria-label={label}>
        {options.map((option) => (
          <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
            {option.value === value && (
              <motion.span layoutId={`seg-${id}`} className="seg-indicator" transition={{ type: 'spring', stiffness: 520, damping: 38 }} />
            )}
            {option.label}
          </button>
        ))}
      </div>
    </div>
  )
}

interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  description?: string
}

export function Switch({ checked, onChange, label, description }: SwitchProps) {
  return (
    <div className="row-between">
      <div className="grow">
        <div style={{ fontWeight: 650 }}>{label}</div>
        {description && <div className="small muted">{description}</div>}
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} className="switch" onClick={() => onChange(!checked)}>
        <motion.span className="knob" animate={{ x: checked ? 20 : 0 }} transition={{ type: 'spring', stiffness: 600, damping: 32 }} />
      </button>
    </div>
  )
}

interface MoneyFieldProps extends FieldProps {
  value: string
  onChange: (value: string) => void
  autoFocus?: boolean
  big?: boolean
  placeholder?: string
}

/** Поле суми в гривнях: цифри, кома або крапка, не більше двох знаків після коми. */
export function MoneyField({ value, onChange, label, hint, error, autoFocus, big, placeholder = '0' }: MoneyFieldProps) {
  return (
    <TextField
      label={label}
      hint={hint}
      error={error}
      className={big ? 'amount-input' : undefined}
      inputMode="decimal"
      autoComplete="off"
      autoFocus={autoFocus}
      placeholder={placeholder}
      value={value}
      onChange={(event) => {
        const next = event.target.value.replace(/[^\d.,\s]/g, '')
        if (/^\s*\d*([.,]\d{0,2})?\s*$/.test(next.replace(/\s/g, ''))) onChange(next)
      }}
    />
  )
}
