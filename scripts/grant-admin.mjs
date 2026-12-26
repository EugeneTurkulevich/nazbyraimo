// Видає (або забирає) права суперадміна - кастомний claim `admin: true`.
//
//   npm run admin:grant -- user@example.com                 видати
//   npm run admin:grant -- user@example.com --revoke        забрати
//   npm run admin:grant -- user@example.com --project <id>  явно вказати проєкт
//
// Автентифікація: Application Default Credentials (`gcloud auth application-default login`).
// Ключ сервісного акаунта в репозиторій не кладіть. З емулятором Auth (FIREBASE_AUTH_EMULATOR_HOST)
// скрипт працює без облікових даних.
import { readFileSync } from 'node:fs'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'

const args = process.argv.slice(2)
const email = args.find((a) => !a.startsWith('--') && a.includes('@'))
const revoke = args.includes('--revoke')
const projectFlag = args.indexOf('--project')

if (!email) {
  console.error('Використання: npm run admin:grant -- <email> [--revoke] [--project <id>]')
  process.exit(2)
}

function defaultProject() {
  try {
    return JSON.parse(readFileSync(new URL('../.firebaserc', import.meta.url), 'utf8')).projects?.default
  } catch {
    return undefined
  }
}

const projectId =
  (projectFlag !== -1 ? args[projectFlag + 1] : undefined) ??
  process.env.GOOGLE_CLOUD_PROJECT ??
  process.env.GCLOUD_PROJECT ??
  defaultProject()

if (!projectId) {
  console.error('Не вдалося визначити проєкт. Вкажіть --project <id> або GOOGLE_CLOUD_PROJECT.')
  process.exit(2)
}

initializeApp({ projectId })
const auth = getAuth()

try {
  const user = await auth.getUserByEmail(email)
  const claims = { ...(user.customClaims ?? {}) }
  if (revoke) delete claims.admin
  else claims.admin = true
  await auth.setCustomUserClaims(user.uid, claims)
  await auth.revokeRefreshTokens(user.uid)
  console.log(`${revoke ? 'Права забрано' : 'Права видано'}: ${email} (uid ${user.uid}, проєкт ${projectId}).`)
  console.log('Користувачу потрібно вийти й увійти знову, щоб оновити токен.')
} catch (error) {
  console.error(`Помилка: ${error instanceof Error ? error.message : error}`)
  if (String(error).includes('no-user-record') || String(error).includes('user-not-found')) {
    console.error('Спершу зареєструйтесь у застосунку цим email, потім повторіть команду.')
  }
  process.exit(1)
}
