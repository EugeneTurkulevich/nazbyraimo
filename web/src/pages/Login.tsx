import { motion } from 'motion/react'
import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { safeNext } from '../lib/nav'
import { useAuth } from '../state/AuthContext'
import { useToast } from '../state/ToastContext'
import { Button } from '../ui/Button'
import { TextField, Segmented } from '../ui/Inputs'
import { Page, TopBar } from '../ui/Layout'

export function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  )
}

export function LoginPage() {
  const { user, ready, signInGoogle, signInEmail, signUpEmail, resetPassword } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const next = safeNext(params.get('next'))
  const [mode, setMode] = useState<'in' | 'up'>('in')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState<'google' | 'email' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (ready && user) navigate(next, { replace: true })
  }, [ready, user, next, navigate])

  const run = async (kind: 'google' | 'email', action: () => Promise<void>) => {
    setBusy(kind)
    setError(null)
    try {
      await action()
    } catch (e) {
      const message = e instanceof Error ? e.message : ''
      if (message) setError(message)
    } finally {
      setBusy(null)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void run('email', () => (mode === 'in' ? signInEmail(email, password) : signUpEmail(email, password, name)))
  }

  const forgot = async () => {
    if (!email.trim()) {
      setError('Спершу введіть email')
      return
    }
    try {
      await resetPassword(email)
      toast.show('Лист для скидання пароля надіслано', 'success')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не вдалося надіслати лист')
    }
  }

  return (
    <>
      <TopBar back="/" />
      <Page nav={false}>
        <div className="stack-lg" style={{ paddingTop: 8 }}>
          <div className="stack" style={{ alignItems: 'center', textAlign: 'center' }}>
            <motion.img src="/favicon.svg" alt="" width={72} height={72} initial={{ scale: 0.6, rotate: -12, opacity: 0 }} animate={{ scale: 1, rotate: 0, opacity: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 16 }} />
            <h1>{mode === 'in' ? 'Вхід у Збирайку' : 'Створити акаунт'}</h1>
            <p className="muted">Створюйте збори, ведіть облік внесків і витрат, діліться прогресом.</p>
          </div>

          <Button variant="secondary" block loading={busy === 'google'} onClick={() => void run('google', signInGoogle)} style={{ background: 'var(--surface)', border: '1.5px solid var(--border)' }}>
            <GoogleLogo /> Продовжити з Google
          </Button>

          <div className="row muted small" aria-hidden="true">
            <div className="divider grow" /> або email <div className="divider grow" />
          </div>

          <form className="stack" onSubmit={submit} noValidate>
            <Segmented
              value={mode}
              options={[
                { value: 'in', label: 'Вхід' },
                { value: 'up', label: 'Реєстрація' },
              ]}
              onChange={(value) => {
                setMode(value)
                setError(null)
              }}
            />
            {mode === 'up' && <TextField label="Імʼя" autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Як вас звати" />}
            <TextField label="Email" type="email" autoComplete="email" inputMode="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" />
            <TextField
              label="Пароль"
              type="password"
              autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Щонайменше 6 символів"
              error={error}
            />
            <Button type="submit" block loading={busy === 'email'} disabled={!email || !password}>
              {mode === 'in' ? 'Увійти' : 'Створити акаунт'}
            </Button>
            {mode === 'in' && (
              <Button variant="ghost" size="sm" onClick={() => void forgot()}>
                Забули пароль?
              </Button>
            )}
          </form>
        </div>
      </Page>
    </>
  )
}
