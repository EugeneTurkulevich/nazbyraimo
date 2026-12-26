import { motion } from 'motion/react'
import type { ReactNode } from 'react'
import { NavLink, useNavigate } from 'react-router'
import { IconButton } from './Button'
import { Icon } from './Icon'

interface TopBarProps {
  title?: string
  back?: boolean | string
  right?: ReactNode
}

export function TopBar({ title, back, right }: TopBarProps) {
  const navigate = useNavigate()
  return (
    <header className="topbar">
      <div className="topbar-inner">
        {back && (
          <IconButton label="Назад" onClick={() => (typeof back === 'string' ? navigate(back) : window.history.length > 1 ? navigate(-1) : navigate('/'))}>
            <Icon name="back" />
          </IconButton>
        )}
        <div className="topbar-title">{title}</div>
        {right}
      </div>
    </header>
  )
}

/** Контейнер сторінки з плавною появою. */
export function Page({ children, nav = true }: { children: ReactNode; nav?: boolean }) {
  return (
    <motion.main
      className={`page ${nav ? '' : 'no-nav'}`}
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.main>
  )
}

/** Поява елементів списку по черзі. */
export const listContainer = {
  hidden: {},
  show: { transition: { staggerChildren: 0.05, delayChildren: 0.05 } },
}
export const listItem = {
  hidden: { opacity: 0, y: 12 },
  show: { opacity: 1, y: 0, transition: { duration: 0.35, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] } },
}

export function BottomNav() {
  return (
    <nav className="bottom-nav" aria-label="Основна навігація">
      <div className="bottom-nav-inner">
        <NavItem to="/" icon="home" label="Головна" end />
        <NavLink to="/new" className="nav-plus" aria-label="Новий збір">
          <motion.span whileTap={{ scale: 0.88, rotate: 90 }} transition={{ type: 'spring', stiffness: 500, damping: 22 }} style={{ display: 'grid' }}>
            <Icon name="plus" size={28} />
          </motion.span>
        </NavLink>
        <NavItem to="/me" icon="user" label="Профіль" />
      </div>
    </nav>
  )
}

function NavItem({ to, icon, label, end }: { to: string; icon: 'home' | 'user'; label: string; end?: boolean }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
      {({ isActive }) => (
        <>
          {isActive && <motion.span layoutId="nav-pill" className="nav-pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
          <Icon name={icon} />
          <span>{label}</span>
        </>
      )}
    </NavLink>
  )
}

interface TabsProps<T extends string> {
  value: T
  options: { value: T; label: string; badge?: number }[]
  onChange: (value: T) => void
  id: string
}

export function Tabs<T extends string>({ value, options, onChange, id }: TabsProps<T>) {
  return (
    <div className="tabs" role="tablist">
      {options.map((option) => (
        <button key={option.value} type="button" role="tab" aria-selected={option.value === value} className="tab" onClick={() => onChange(option.value)}>
          {option.value === value && <motion.span layoutId={`tab-${id}`} className="tab-bg" transition={{ type: 'spring', stiffness: 520, damping: 40 }} />}
          <span>
            {option.label}
            {option.badge ? <span className="badge">{option.badge}</span> : null}
          </span>
        </button>
      ))}
    </div>
  )
}
