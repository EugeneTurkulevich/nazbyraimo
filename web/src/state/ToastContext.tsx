import { AnimatePresence, motion } from 'motion/react'
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { Icon } from '../ui/Icon'

type ToastKind = 'info' | 'success' | 'error'

interface ToastItem {
  id: number
  kind: ToastKind
  message: string
}

interface ToastApi {
  show: (message: string, kind?: ToastKind) => void
  error: (error: unknown) => void
}

const ToastContext = createContext<ToastApi | null>(null)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const nextId = useRef(1)

  const show = useCallback((message: string, kind: ToastKind = 'info') => {
    if (!message) return
    const id = nextId.current++
    setItems((current) => [...current.slice(-2), { id, kind, message }])
    window.setTimeout(() => setItems((current) => current.filter((item) => item.id !== id)), kind === 'error' ? 5200 : 3200)
  }, [])

  const error = useCallback(
    (e: unknown) => {
      const message = e instanceof Error ? e.message : 'Щось пішло не так'
      show(message, 'error')
    },
    [show],
  )

  const api = useMemo(() => ({ show, error }), [show, error])

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        <AnimatePresence>
          {items.map((item) => (
            <motion.div
              key={item.id}
              layout
              className={`toast ${item.kind === 'info' ? '' : item.kind}`}
              initial={{ opacity: 0, y: -24, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -16, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 460, damping: 32 }}
            >
              <Icon name={item.kind === 'error' ? 'alert' : item.kind === 'success' ? 'check' : 'info'} size={20} />
              <span>{item.message}</span>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  )
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast поза ToastProvider')
  return ctx
}
