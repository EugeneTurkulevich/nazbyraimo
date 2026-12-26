import { AnimatePresence, motion, useDragControls } from 'motion/react'
import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from './Button'
import { Icon } from './Icon'

interface SheetProps {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
}

/** Нижня шторка: тягнеться вниз за ручку, закривається Esc або тапом по затемненню. */
export function Sheet({ open, onClose, title, children }: SheetProps) {
  const controls = useDragControls()
  const panel = useRef<HTMLDivElement>(null)
  // `onClose` у батьків - нова функція на кожен рендер: тримаємо її в `ref`, інакше ефект нижче перезапускався б від
  // кожного оновлення даних на сторінці й щоразу повертав фокус на попередній елемент (поле вводу «стрибало»).
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current()
    }
    window.addEventListener('keydown', onKey)
    const returnFocus = document.activeElement as HTMLElement | null
    // Фокус у шторку, щоб екранні читачі й клавіатура працювали всередині.
    const timer = window.setTimeout(() => panel.current?.focus(), 50)
    return () => {
      document.body.style.overflow = previous
      window.removeEventListener('keydown', onKey)
      window.clearTimeout(timer)
      returnFocus?.focus?.()
    }
  }, [open])

  return createPortal(
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            key="backdrop"
            className="sheet-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
          />
          <motion.div
            key="panel"
            ref={panel}
            tabIndex={-1}
            className="sheet"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 34, stiffness: 380 }}
            drag="y"
            dragListener={false}
            dragControls={controls}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.6 }}
            onDragEnd={(_, info) => {
              if (info.offset.y > 110 || info.velocity.y > 600) onClose()
            }}
            style={{ outline: 'none' }}
          >
            <div className="sheet-handle" onPointerDown={(event) => controls.start(event)} />
            <div className="sheet-header">
              <h2>{title}</h2>
              <IconButton label="Закрити" onClick={onClose}>
                <Icon name="close" />
              </IconButton>
            </div>
            <div className="sheet-body">{children}</div>
          </motion.div>
        </>
      )}
    </AnimatePresence>,
    document.body,
  )
}
