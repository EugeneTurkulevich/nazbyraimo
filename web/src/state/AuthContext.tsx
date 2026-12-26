import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as fbSignOut,
  updateProfile,
  type User,
} from 'firebase/auth'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AppError } from '../lib/errors'
import { auth } from '../firebase'

interface AuthState {
  user: User | null
  /** false, поки Firebase визначає, чи є активна сесія. */
  ready: boolean
  isAdmin: boolean
  verified: boolean
  signInGoogle: () => Promise<void>
  signInEmail: (email: string, password: string) => Promise<void>
  signUpEmail: (email: string, password: string, name: string) => Promise<void>
  resetPassword: (email: string) => Promise<void>
  sendVerification: () => Promise<void>
  /** Оновлює токен (після підтвердження email чи видачі прав). */
  reloadUser: () => Promise<void>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthState | null>(null)

const AUTH_MESSAGES: Record<string, string> = {
  'auth/invalid-credential': 'Невірний email або пароль',
  'auth/wrong-password': 'Невірний email або пароль',
  'auth/user-not-found': 'Невірний email або пароль',
  'auth/invalid-email': 'Некоректний email',
  'auth/email-already-in-use': 'Акаунт із таким email уже існує. Увійдіть або скористайтесь «Забули пароль»',
  'auth/weak-password': 'Пароль надто простий: потрібно щонайменше 6 символів',
  'auth/too-many-requests': 'Забагато спроб. Спробуйте трохи пізніше',
  'auth/network-request-failed': 'Немає звʼязку з мережею',
  'auth/popup-closed-by-user': '',
  'auth/cancelled-popup-request': '',
  'auth/user-disabled': 'Акаунт заблоковано адміністратором',
  'auth/popup-blocked': 'Браузер заблокував вікно входу. Дозвольте спливаючі вікна й повторіть',
  'auth/account-exists-with-different-credential': 'Акаунт із цим email уже існує з іншим способом входу',
}

function wrap(error: unknown): never {
  const code = (error as { code?: string }).code ?? ''
  const message = AUTH_MESSAGES[code]
  if (message === '') throw new AppError('', 'cancelled')
  throw new AppError(message ?? 'Не вдалося виконати вхід. Спробуйте ще раз', code)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [ready, setReady] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(
    () =>
      onAuthStateChanged(auth, (next) => {
        setUser(next)
        setReady(true)
      }),
    [],
  )

  useEffect(() => {
    let cancelled = false
    if (!user) {
      setIsAdmin(false)
      return
    }
    void user.getIdTokenResult().then((result) => {
      if (!cancelled) setIsAdmin(result.claims.admin === true)
    })
    return () => {
      cancelled = true
    }
  }, [user, tick])

  const signInGoogle = useCallback(async () => {
    try {
      await signInWithPopup(auth, new GoogleAuthProvider())
    } catch (error) {
      wrap(error)
    }
  }, [])

  const signInEmail = useCallback(async (email: string, password: string) => {
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password)
    } catch (error) {
      wrap(error)
    }
  }, [])

  const signUpEmail = useCallback(async (email: string, password: string, name: string) => {
    try {
      const { user: created } = await createUserWithEmailAndPassword(auth, email.trim(), password)
      if (name.trim()) await updateProfile(created, { displayName: name.trim() })
      await sendEmailVerification(created)
    } catch (error) {
      wrap(error)
    }
  }, [])

  const resetPassword = useCallback(async (email: string) => {
    try {
      await sendPasswordResetEmail(auth, email.trim())
    } catch (error) {
      wrap(error)
    }
  }, [])

  const sendVerification = useCallback(async () => {
    if (!auth.currentUser) return
    try {
      await sendEmailVerification(auth.currentUser)
    } catch (error) {
      wrap(error)
    }
  }, [])

  const reloadUser = useCallback(async () => {
    if (!auth.currentUser) return
    await auth.currentUser.reload()
    await auth.currentUser.getIdToken(true)
    setUser(auth.currentUser)
    setTick((n) => n + 1)
  }, [])

  const signOut = useCallback(async () => {
    await fbSignOut(auth)
  }, [])

  const value = useMemo<AuthState>(
    () => ({
      user,
      ready,
      isAdmin,
      verified: user?.emailVerified === true,
      signInGoogle,
      signInEmail,
      signUpEmail,
      resetPassword,
      sendVerification,
      reloadUser,
      signOut,
    }),
    [user, ready, isAdmin, tick, signInGoogle, signInEmail, signUpEmail, resetPassword, sendVerification, reloadUser, signOut],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth поза AuthProvider')
  return ctx
}
