// Допоміжні функції для скриптів, що працюють з локальними емуляторами Firebase.
export const PROJECT = process.env.GCLOUD_PROJECT ?? 'demo-zbyraika'
export const REGION = 'europe-west1'
export const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099'}`
export const FUNCTIONS = `http://${process.env.FUNCTIONS_EMULATOR_HOST ?? '127.0.0.1:5001'}`
export const FIRESTORE = `http://${process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080'}`

const json = { 'content-type': 'application/json' }

/** Реєструє користувача в емуляторі Auth. Повертає { idToken, localId }. */
export async function signUp(email, { verified = true, password = 'secret-pass-1', name } = {}) {
  const res = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ email, password, displayName: name, returnSecureToken: true }),
  })
  const body = await res.json()
  if (!body.localId) throw new Error(`signUp failed: ${JSON.stringify(body)}`)
  if (!verified) return { idToken: body.idToken, localId: body.localId, password }
  await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:update`, {
    method: 'POST',
    headers: { ...json, authorization: 'Bearer owner' },
    body: JSON.stringify({ localId: body.localId, emailVerified: true, displayName: name }),
  })
  // Токен треба отримати заново, щоб у ньому з'явився email_verified.
  const login = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  })
  const fresh = await login.json()
  return { idToken: fresh.idToken, localId: body.localId, password }
}

/** Виклик callable-функції по HTTP. Повертає { status, result?, error? }. */
export async function call(name, data, token) {
  const res = await fetch(`${FUNCTIONS}/${PROJECT}/${REGION}/${name}`, {
    method: 'POST',
    headers: { ...json, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ data }),
  })
  const body = await res.json()
  return { status: res.status, ...body }
}

/** Читання документа через REST Firestore (з токеном або без). */
export async function readDoc(path, token) {
  const res = await fetch(`${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents/${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })
  return { status: res.status, body: await res.json() }
}

/** Вхід існуючого користувача (свіжий токен, наприклад після зміни claims). */
export async function signIn(email, password = 'secret-pass-1') {
  const res = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  })
  const body = await res.json()
  if (!body.idToken) throw new Error(`signIn failed: ${JSON.stringify(body)}`)
  return body.idToken
}
