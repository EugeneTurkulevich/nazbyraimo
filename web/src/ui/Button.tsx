import { motion, type HTMLMotionProps } from 'motion/react'
import { useEffect, useState, type ReactNode } from 'react'

interface ButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success'
  size?: 'md' | 'sm'
  block?: boolean
  loading?: boolean
  children?: ReactNode
}

export function Button({ variant = 'primary', size = 'md', block, loading, disabled, className, children, type = 'button', ...rest }: ButtonProps) {
  const classes = ['btn', `btn-${variant}`, size === 'sm' ? 'btn-sm' : '', block ? 'btn-block' : '', className ?? ''].filter(Boolean).join(' ')
  return (
    <motion.button
      type={type}
      className={classes}
      disabled={disabled || loading}
      whileTap={disabled || loading ? undefined : { scale: 0.97 }}
      transition={{ type: 'spring', stiffness: 500, damping: 30 }}
      {...rest}
    >
      {loading ? <span className="spinner" aria-label="Завантаження" /> : children}
    </motion.button>
  )
}

interface IconButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  label: string
  children: ReactNode
}

export function IconButton({ label, children, className, type = 'button', ...rest }: IconButtonProps) {
  return (
    <motion.button
      type={type}
      aria-label={label}
      title={label}
      className={`icon-btn ${className ?? ''}`}
      whileTap={{ scale: 0.9 }}
      transition={{ type: 'spring', stiffness: 500, damping: 30 }}
      {...rest}
    >
      {children}
    </motion.button>
  )
}

interface ConfirmButtonProps extends Omit<ButtonProps, 'onClick' | 'children'> {
  label: ReactNode
  confirmLabel?: ReactNode
  onConfirm: () => void
}

/** Небезпечна дія у два дотики: перший «заряджає» кнопку, другий (протягом 3 с) виконує. */
export function ConfirmButton({ label, confirmLabel = 'Точно? Натисніть ще раз', onConfirm, variant = 'danger', ...rest }: ConfirmButtonProps) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(false), 3000)
    return () => window.clearTimeout(timer)
  }, [armed])
  return (
    <Button
      {...rest}
      variant={armed ? 'primary' : variant}
      style={armed ? { background: 'var(--danger)', boxShadow: 'none' } : undefined}
      onClick={() => {
        if (!armed) {
          setArmed(true)
          return
        }
        setArmed(false)
        onConfirm()
      }}
    >
      {armed ? confirmLabel : label}
    </Button>
  )
}
