// Деплой у прод Firebase одним відтворюваним кроком. Регламент і відомі проблеми: docs/DEPLOY.md.
//
//   npm run deploy:prod                        перевірки → Firestore → Functions → Hosting → перевірка
//   npm run deploy:prod -- --only hosting      лише частина: firestore, functions, hosting (через кому)
//   npm run deploy:prod -- --dry-run           підготовка, перевірки й збірка без публікації
//   npm run deploy:prod -- --skip-checks       без typecheck і тестів
//   npm run deploy:prod -- --allow-branch      дозволити не-main або незакомічені зміни (відкат, експеримент)
//   npm run deploy:prod -- --project <id>      інший проєкт (за замовчуванням з .firebaserc)
//
// За замовчуванням деплоїться лише main, який збігається з origin/main, без незакомічених змін.
//
// Автентифікація (за пріоритетом):
//   1. GOOGLE_APPLICATION_CREDENTIALS - шлях до ключа сервісного акаунта;
//   2. FIREBASE_SERVICE_ACCOUNT_JSON - вміст ключа, сирий JSON або base64 (так його зберігає хмарне
//      середовище). Скрипт кладе його у тимчасовий файл (права 0600) і видаляє при виході;
//   3. інакше - вхід, виконаний через `firebase login`.
// Ключ API вебзастосунку скрипт бере з Firebase і передає збірці змінною середовища, на диск він не
// потрапляє. Ключ сервісного акаунта в репозиторій не кладіть.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const args = process.argv.slice(2)
const has = (name) => args.includes(`--${name}`)
const option = (name) => {
  const i = args.indexOf(`--${name}`)
  return i === -1 ? undefined : args[i + 1]
}

const STAGES = ['firestore', 'functions', 'hosting']
const only = option('only')?.split(',') ?? STAGES
const dryRun = has('dry-run')
const win = process.platform === 'win32'
const firebase = join(root, 'node_modules', '.bin', win ? 'firebase.cmd' : 'firebase')

function fail(message) {
  console.error(`\nПомилка: ${message}`)
  process.exit(1)
}

function step(title) {
  console.log(`\n=== ${title}`)
}

function capture(cmd, cmdArgs) {
  const r = spawnSync(cmd, cmdArgs, { cwd: root, encoding: 'utf8', shell: win })
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

// Виводить результат у консоль наживо і повертає його разом із кодом завершення. Код не губиться
// (на відміну від `| tail`): його перевіряє кожен виклик.
function run(cmd, cmdArgs, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(cmd, cmdArgs, { cwd: root, env, shell: win, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => {
      output += chunk
      process.stdout.write(chunk)
    })
    child.stderr.on('data', (chunk) => {
      output += chunk
      process.stderr.write(chunk)
    })
    child.on('error', (error) => resolve({ status: 1, output: String(error) }))
    child.on('close', (status) => resolve({ status: status ?? 1, output }))
  })
}

function parseEnv(text) {
  const result = {}
  for (const line of text.split(/\r?\n/)) {
    if (line.trimStart().startsWith('#')) continue
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (m) result[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return result
}

const tempDirs = []
process.on('exit', () => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
})
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130))

function readProject() {
  const project =
    option('project') ?? JSON.parse(readFileSync(join(root, '.firebaserc'), 'utf8')).projects?.default
  if (!project) fail('не вдалося визначити проєкт: вкажіть --project <id> або задайте default у .firebaserc.')
  return project
}

function setupCredentials(project) {
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    if (!existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
      fail('GOOGLE_APPLICATION_CREDENTIALS вказує на неіснуючий файл.')
    }
    return 'GOOGLE_APPLICATION_CREDENTIALS'
  }
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()
  if (!raw) return 'вхід через firebase login (ключ сервісного акаунта не задано)'
  const text = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')
  let key
  try {
    key = JSON.parse(text)
  } catch {
    fail('FIREBASE_SERVICE_ACCOUNT_JSON не є ні JSON, ні base64 від JSON.')
  }
  if (key.type !== 'service_account') fail('FIREBASE_SERVICE_ACCOUNT_JSON не є ключем сервісного акаунта.')
  if (key.project_id !== project) fail(`ключ належить проєкту ${key.project_id}, а деплой іде у ${project}.`)
  const dir = mkdtempSync(join(tmpdir(), 'zbyraika-deploy-'))
  tempDirs.push(dir)
  const file = join(dir, 'key.json')
  writeFileSync(file, text, { mode: 0o600 })
  process.env.GOOGLE_APPLICATION_CREDENTIALS = file
  return `сервісний акаунт ${key.client_email} (тимчасовий файл, буде видалено)`
}

function preflightGit() {
  const git = (...gitArgs) => capture('git', gitArgs).stdout.trim()
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
  console.log(`Гілка ${branch}, коміт ${git('rev-parse', '--short', 'HEAD')}`)
  if (has('allow-branch')) return
  if (branch !== 'main') fail(`деплой дозволено лише з main (зараз ${branch}). Для відкату додайте --allow-branch.`)
  if (git('status', '--porcelain')) fail('є незакомічені зміни: закомітьте їх або додайте --allow-branch.')
  if (capture('git', ['fetch', 'origin', 'main', '--quiet']).status !== 0) {
    fail('не вдалося оновити origin/main: перевірте мережу.')
  }
  if (git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main')) {
    fail('локальний main відрізняється від origin/main: виконайте git pull або запуште зміни.')
  }
}

// Публічні значення беремо з web/deploy.env, ключ API - з Firebase. Усе передаємо збірці змінними
// середовища процесу: Vite віддає їм найвищий пріоритет, тож web/.env.local (емулятори) не заважає.
function readWebEnv(project) {
  const env = parseEnv(readFileSync(join(root, 'web', 'deploy.env'), 'utf8'))
  if (env.VITE_FIREBASE_PROJECT_ID !== project) {
    fail(`web/deploy.env: проєкт ${env.VITE_FIREBASE_PROJECT_ID}, а деплой іде у ${project}.`)
  }
  for (const key of ['VITE_FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_MESSAGING_SENDER_ID', 'VITE_FIREBASE_APP_ID']) {
    if (!env[key]) fail(`web/deploy.env: не задано ${key}.`)
  }
  const sdk = capture(firebase, ['apps:sdkconfig', 'WEB', env.VITE_FIREBASE_APP_ID, '--project', project, '--non-interactive'])
  const apiKey = sdk.stdout.match(/["']?apiKey["']?\s*:\s*["']([^"']+)["']/)?.[1]
  if (!apiKey) fail(`не вдалося отримати ключ API веб-застосунку (apps:sdkconfig, код ${sdk.status}).\n${sdk.stderr.trim()}`)
  if (!env.VITE_APPCHECK_SITE_KEY) console.warn('Увага: VITE_APPCHECK_SITE_KEY порожній, App Check у збірці вимкнено.')
  return { ...env, VITE_FIREBASE_API_KEY: apiKey, VITE_USE_EMULATORS: 'false' }
}

async function buildWeb(webEnv) {
  const built = await run('npm', ['run', 'build', '-w', 'web'], { ...process.env, ...webEnv })
  if (built.status !== 0) fail('збірка web не пройшла.')
  const assets = join(root, 'web', 'dist', 'assets')
  const bundle = readdirSync(assets)
    .filter((file) => file.endsWith('.js'))
    .map((file) => readFileSync(join(assets, file), 'utf8'))
    .join('\n')
  if (bundle.includes('demo-zbyraika')) fail('у збірці лишилися значення емулятора (demo-zbyraika).')
  if (!bundle.includes(webEnv.VITE_FIREBASE_AUTH_DOMAIN)) {
    fail('у збірці немає authDomain проєкту: змінні середовища не потрапили в Vite.')
  }
  console.log('Збірка web містить конфігурацію проєкту, значень емулятора немає.')
}

async function verify(project) {
  step('Перевірка після деплою')
  if (only.includes('functions')) {
    const list = capture(firebase, ['functions:list', '--project', project, '--non-interactive'])
    const count = list.stdout.split('\n').filter((line) => line.includes('europe-west1')).length
    console.log(`Функцій у europe-west1: ${count}`)
  }
  if (!only.includes('hosting')) return
  for (const path of ['/', '/login']) {
    const url = `https://${project}.web.app${path}`
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
      console.log(`${url} -> ${response.status}`)
      if (response.status !== 200) fail(`${url} відповів ${response.status}.`)
    } catch (error) {
      console.warn(`${url}: не вдалося перевірити (${error.cause?.code ?? error.name}). Хмарні сесії можуть не мати доступу до *.web.app: відкрийте сайт вручну.`)
    }
  }
}

async function main() {
  const project = readProject()
  for (const stage of only) if (!STAGES.includes(stage)) fail(`невідомий етап "${stage}". Доступні: ${STAGES.join(', ')}.`)
  step(`Проєкт ${project}: ${only.join(' → ')}${dryRun ? ' (dry-run, без публікації)' : ''}`)

  preflightGit()
  if (!existsSync(join(root, 'node_modules'))) fail('немає node_modules: виконайте npm ci.')
  const functionsEnv = join(root, 'functions', `.env.${project}`)
  if (!existsSync(functionsEnv)) fail(`немає functions/.env.${project}: без нього ENFORCE_APP_CHECK тихо стане false.`)
  console.log(`ENFORCE_APP_CHECK=${parseEnv(readFileSync(functionsEnv, 'utf8')).ENFORCE_APP_CHECK ?? '(не задано, false)'}`)
  console.log(`Облікові дані: ${setupCredentials(project)}`)

  if (!has('skip-checks')) {
    for (const script of ['typecheck', 'test']) {
      step(`npm run ${script}`)
      if ((await run('npm', ['run', script])).status !== 0) fail(`npm run ${script} не пройшов.`)
    }
  }

  let webEnv = process.env
  if (only.includes('hosting')) {
    step('Збірка web')
    webEnv = { ...process.env, ...readWebEnv(project) }
    await buildWeb(webEnv)
  }

  for (const stage of STAGES.filter((s) => only.includes(s))) {
    step(`Деплой: ${stage}`)
    if (dryRun) {
      console.log('(dry-run: пропущено)')
      continue
    }
    const deployArgs = ['deploy', '--only', stage, '--project', project, '--non-interactive']
    const result = await run(firebase, deployArgs, stage === 'hosting' ? webEnv : process.env)
    // Функції вже розгорнуто, але CLI в неінтерактивному режимі повертає помилку, якщо в Artifact
    // Registry немає політики очищення образів. Це не збій деплою.
    const onlyPolicyMissing =
      stage === 'functions' &&
      result.output.includes('Functions successfully deployed') &&
      result.output.includes('cleanup policy')
    if (result.status !== 0 && !onlyPolicyMissing) fail(`firebase deploy --only ${stage} завершився з помилкою.`)
    if (onlyPolicyMissing) {
      console.warn(`\nУвага: політику очищення образів не задано. Виконайте: npx firebase functions:artifacts:setpolicy --location europe-west1 --project ${project}`)
    }
  }

  if (!dryRun) await verify(project)
  console.log(`\nГотово${dryRun ? ' (dry-run)' : ''}.`)
}

await main()
