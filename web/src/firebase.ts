import { initializeApp } from 'firebase/app'
import { ReCaptchaEnterpriseProvider, initializeAppCheck } from 'firebase/app-check'
import { browserPopupRedirectResolver, browserSessionPersistence, connectAuthEmulator, getAuth, inMemoryPersistence, initializeAuth } from 'firebase/auth'
import {
  connectFirestoreEmulator,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore'
import { connectFunctionsEmulator, getFunctions } from 'firebase/functions'

const env = import.meta.env

/** Чи сторінка відкрита в iframe чужого сайту (батьківське вікно недоступне). */
function inCrossOriginFrame(): boolean {
  if (typeof window === 'undefined' || window.parent === window) return false
  try {
    void window.parent.location.href
    return false
  } catch {
    return true
  }
}

const CROSS_ORIGIN_EMBED = typeof window !== 'undefined' && window.location.pathname.startsWith('/embed/') && inCrossOriginFrame()

// У iframe чужого сайту браузери часто забороняють IndexedDB (і localStorage) для сторонніх сайтів. Firebase SDK
// у такому разі зависає на записі «heartbeat» (запит входу не відправляється взагалі). Тому для такого віджета
// ховаємо IndexedDB від SDK: він переходить на варіанти без нього. Сховища все одно немає, нічого не втрачається.
if (CROSS_ORIGIN_EMBED) {
  try {
    Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true })
  } catch {
    // Якщо замінити не вдалось, лишаємо як є: вхід працюватиме там, де сховище доступне.
  }
}

export const USE_EMULATORS = env.VITE_USE_EMULATORS === 'true'

const app = initializeApp({
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
})

// App Check має бути ініціалізований до першого звернення до Firestore, Auth і Functions.
if (!USE_EMULATORS && env.VITE_APPCHECK_SITE_KEY) {
  if (import.meta.env.DEV) self.FIREBASE_APPCHECK_DEBUG_TOKEN = true
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(env.VITE_APPCHECK_SITE_KEY),
    isTokenAutoRefreshEnabled: true,
  })
}

// Віджет у чужому iframe тримає сесію лише в sessionStorage чи памʼяті: вхід діє до перезавантаження, а не «назавжди».
export const auth = CROSS_ORIGIN_EMBED
  ? initializeAuth(app, { persistence: [browserSessionPersistence, inMemoryPersistence], popupRedirectResolver: browserPopupRedirectResolver })
  : getAuth(app)
auth.languageCode = 'uk'

/**
 * Віджет для вбудовування (`/embed/…`) працює в iframe на чужому сайті, де багато браузерів блокують сховище
 * (localStorage, IndexedDB) для сторонніх сайтів. Тому там Firestore без постійного кешу: інакше його
 * синхронізація вкладок кидає SecurityError і віджет лишається порожнім.
 */
const EMBEDDED = typeof window !== 'undefined' && window.location.pathname.startsWith('/embed/')

function createFirestore() {
  if (EMBEDDED) return initializeFirestore(app, { localCache: memoryLocalCache() })
  try {
    // Локальний кеш: повторні відкриття сторінок не читають із сервера, а офлайн працює.
    return initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    })
  } catch {
    return initializeFirestore(app, { localCache: memoryLocalCache() })
  }
}

export const db = createFirestore()
export const functions = getFunctions(app, env.VITE_FUNCTIONS_REGION ?? 'europe-west1')

if (USE_EMULATORS) {
  const host = window.location.hostname || '127.0.0.1'
  connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true })
  connectFirestoreEmulator(db, host, 8080)
  connectFunctionsEmulator(functions, host, 5001)
}
