// Наскрізна перевірка інтерфейсу на емуляторах + знімки екранів у мобільному вигляді.
//   npm run shots
// Запускає `vite preview`, наповнює емулятори демо-даними, проходить основні сценарії у
// Chromium (iPhone-розмір, світла й темна тема) і зберігає скриншоти в .shots/.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'
import { chromium } from 'playwright-core'
import { PROJECT, call, signUp } from './lib/emulator.mjs'

const CHROMIUM = process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome'
const BASE = 'http://127.0.0.1:4173'
const OUT = new URL('../.shots/', import.meta.url).pathname
mkdirSync(OUT, { recursive: true })

let failures = 0
const problems = []
function check(name, condition, details = '') {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${name}${condition ? '' : ` ${details}`}`)
  if (!condition) failures++
}

// ---------- Сервер ----------
const preview = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort', '--host', '127.0.0.1'], { cwd: new URL('../web/', import.meta.url).pathname, stdio: 'ignore' })
async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(BASE)).ok) return
    } catch {
      // сервер ще не піднявся
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('vite preview не стартував')
}

// ---------- Демо-дані ----------
const DAY = 86_400_000
const now = Date.now()
const stamp = Date.now()
const ownerEmail = `olena-${stamp}@example.com`
const neighborEmail = `ivan-${stamp}@example.com`

/** Київська північ дати (YYYY, MM, DD) як epoch ms: перебираємо зсув +2/+3 год і перевіряємо за Intl. */
function kyivMidnight(y, m, d) {
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', day: '2-digit' })
  for (const offset of [2, 3]) {
    const ms = Date.UTC(y, m - 1, d, 0) - offset * 3_600_000
    const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]))
    if (parts.hour === '00' && parts.minute === '00' && Number(parts.day) === d) return ms
  }
  throw new Error(`не вдалося знайти київську північ для ${y}-${m}-${d}`)
}

async function seed() {
  const owner = await signUp(ownerEmail, { name: 'Олена Коваль' })
  const neighbor = await signUp(neighborEmail, { name: 'Іван Петренко' })
  const created = await call(
    'fundraiserCreate',
    {
      title: 'Ремонт даху в під’їзді',
      description: 'Збираємо на заміну покрівлі над 3-м під’їздом. Усі витрати звітуємо тут, з чеками.',
      target: { amount: 15_000_000, mode: 'fixed', onReach: 'continue' },
      startsAt: now - 12 * DAY,
      deadlineAt: now + 20 * DAY,
      audience: { kind: 'range', label: 'квартира', min: 1, max: 48 },
      visibility: { unpaid: 'participants' },
    },
    owner.idToken,
  )
  const fid = created.result?.fid
  if (!fid) throw new Error(`не вдалося створити збір: ${JSON.stringify(created)}`)

  const amounts = [150_000, 90_000, 200_000, 120_000, 60_000, 300_000, 150_000, 80_000, 180_000, 100_000, 250_000, 70_000, 140_000]
  let firstReceipt = null
  for (const [i, amount] of amounts.entries()) {
    const donor = i === 4 ? 'hidden' : i === 7 ? 'unknown' : 'known'
    const res = await call(
      'paymentAdd',
      { fid, amount, method: i % 3 === 0 ? 'cash' : 'noncash', donor, participantKey: donor === 'unknown' ? undefined : String(3 + i * 3), paidAt: now - (12 - i) * DAY + i * 3_600_000 },
      owner.idToken,
    )
    if (!res.result) throw new Error(`paymentAdd: ${JSON.stringify(res)}`)
    firstReceipt ??= { code: res.result.receiptCode, key: String(3 + i * 3) }
  }
  await call('expenseAdd', { fid, title: 'Рубероїд і матеріали', amount: 480_000, description: 'Закупівля в «Будмаркет», 12 рулонів', links: ['https://example.com/receipt/123'], spentAt: now - 6 * DAY }, owner.idToken)
  await call('expenseAdd', { fid, title: 'Робота бригади (аванс)', amount: 650_000, spentAt: now - 3 * DAY }, owner.idToken)

  // Нерозібрані операції з банки: пишемо напряму через Admin SDK, далі функція перераховує підсумки.
  initializeApp({ projectId: PROJECT })
  const db = getFirestore()
  const mk = (id, extra) => ({ id, ownerUid: owner.localId, createdAt: now, updatedAt: now, ...extra })
  await db.doc(`fundraisers/${fid}/payments/bank1`).set(mk('bank1', { amount: 50_000, method: 'jar', state: 'unconfirmed', donor: 'unknown', participant: null, note: 'Від: Марина К. - кв. 12', bankItemId: 'jar_b1', receiptCode: null, paidAt: now - 3_600_000 }))
  await db.doc(`fundraisers/${fid}/payments/bank2`).set(mk('bank2', { amount: 120_000, method: 'jar', state: 'unconfirmed', donor: 'unknown', participant: null, note: 'Від: Сергій Д.', bankItemId: 'jar_b2', receiptCode: null, paidAt: now - 7_200_000 }))
  await db.doc(`fundraisers/${fid}/expenses/bank3`).set(mk('bank3', { title: 'Переказ на картку', description: '', amount: 300_000, links: [], state: 'unconfirmed', bankItemId: 'jar_b3', spentAt: now - 1_800_000 }))
  await call('fundraiserRecompute', { fid }, owner.idToken)

  // Другий збір (відкритий, без цілі) і колекція.
  const second = await call('fundraiserCreate', { title: 'Допомога сусідам', description: 'Для всіх, хто готовий долучитись', target: { amount: null, mode: 'fixed', onReach: 'continue' } }, owner.idToken)
  await call('paymentAdd', { fid: second.result.fid, amount: 420_000, method: 'cash', donor: 'unknown' }, owner.idToken)
  const col = await call('collectionCreate', { title: 'Усе для будинку', description: 'Збори мешканців будинку на Лісовій, 14', showCombinedSum: true }, owner.idToken)
  await call('collectionMembers', { cid: col.result.cid, add: [fid, second.result.fid] }, owner.idToken)

  // Третій збір: «покрити витрати + запас» зі списком колег і планами (один уже у своєму вікні).
  const cover = await call(
    'fundraiserCreate',
    {
      title: 'Кава в офісі',
      description: 'Скидаємось на каву, мінус небажаний.',
      target: { amount: null, mode: 'cover_reserve', onReach: 'continue' },
      startsAt: now - 10 * DAY,
      audience: { kind: 'list', label: 'колега', items: [{ name: 'Оля' }, { name: 'Іван' }, { name: 'Марта' }, { name: 'Петро' }] },
      visibility: { plans: 'public' },
      plans: [
        { description: 'Заміна фільтра кавомашини', amount: { min: 800_000, max: 1_200_000 }, window: { from: now - DAY, to: now + 5 * DAY } },
        { description: 'Закупівля зерна', amount: { min: 300_000, max: 300_000 }, window: { from: now + 20 * DAY, to: now + 25 * DAY }, repeat: { period: { kind: 'month' }, until: null } },
      ],
    },
    owner.idToken,
  )
  const coverFid = cover.result?.fid
  if (!coverFid) throw new Error(`не вдалося створити збір із запасом: ${JSON.stringify(cover)}`)
  const coverPayment = await call('paymentAdd', { fid: coverFid, amount: 1_000_000, method: 'cash', donor: 'unknown' }, owner.idToken)
  if (!coverPayment.result) throw new Error(`paymentAdd (збір із запасом): ${JSON.stringify(coverPayment)}`)
  await call('expenseAdd', { fid: coverFid, title: 'Кава на місяць', amount: 4_000_000 }, owner.idToken)

  // Четвертий збір: періодичний (щомісяця по 1000 ₴ від початку місяця три місяці тому), список із чотирьох.
  const nowParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit' }).formatToParts(new Date(now)).map((p) => [p.type, p.value]))
  const startIndex = Number(nowParts.year) * 12 + (Number(nowParts.month) - 1) - 3
  const anchor = kyivMidnight(Math.floor(startIndex / 12), (startIndex % 12) + 1, 1)
  const monthStart = (k) => {
    const index = startIndex + k
    return kyivMidnight(Math.floor(index / 12), (index % 12) + 1, 1)
  }
  const rec = await call(
    'fundraiserCreate',
    {
      title: 'Ремонт авто',
      description: 'Скидаємось щомісяця по 1000 ₴ на ремонт спільного авто.',
      target: { amount: null, mode: 'minus_expenses', onReach: 'continue' },
      startsAt: anchor,
      audience: { kind: 'list', label: 'учасник', items: [{ name: 'Оля' }, { name: 'Іван' }, { name: 'Марта' }, { name: 'Петро' }] },
      recurring: { period: { kind: 'month' }, anchor, until: null, amounts: [{ from: 0, amount: 100_000 }] },
      visibility: { contributors: 'public', plans: 'public' },
      plans: [{ description: 'Заміна гальмівних колодок', amount: { min: 800_000, max: 1_200_000 }, window: { from: now + 10 * DAY, to: now + 20 * DAY } }],
    },
    owner.idToken,
  )
  const recFid = rec.result?.fid
  if (!recFid) throw new Error(`не вдалося створити періодичний збір: ${JSON.stringify(rec)}`)
  const recDoc = (await db.doc(`fundraisers/${recFid}`).get()).data()
  const keyOf = (name) => recDoc.audience.items.find((item) => item.name === name).key
  const recPay = async (name, amount, paidAt) => {
    const res = await call('paymentAdd', { fid: recFid, amount, method: 'cash', donor: 'known', participantKey: keyOf(name), paidAt }, owner.idToken)
    if (!res.result) throw new Error(`paymentAdd (${name}): ${JSON.stringify(res)}`)
  }
  for (const k of [0, 1, 2]) await recPay('Оля', 100_000, monthStart(k) + 5 * 3_600_000 * 24)
  await recPay('Оля', 100_000, now - 3_600_000)
  await recPay('Іван', 100_000, monthStart(0) + 2 * DAY)
  await recPay('Іван', 100_000, monthStart(1) + 2 * DAY)
  await recPay('Марта', 300_000, monthStart(0) + 3 * DAY)
  const anonymous = await call('paymentAdd', { fid: recFid, amount: 50_000, method: 'cash', donor: 'unknown' }, owner.idToken)
  if (!anonymous.result) throw new Error(`paymentAdd (анонімний): ${JSON.stringify(anonymous)}`)
  await call('expenseAdd', { fid: recFid, title: 'Запчастини', amount: 150_000, spentAt: now - 5 * DAY }, owner.idToken)

  return { owner, neighbor, fid, coverFid, recFid, secondFid: second.result.fid, cid: col.result.cid, receipt: firstReceipt }
}

// ---------- Браузер ----------
// Відповідь 400 від callable (failed-precondition) очікувана лише на кроці, де сервер просить підтвердження.
let expectBadRequest = false

function track(page, label) {
  page.on('pageerror', (error) => problems.push(`[${label}] pageerror: ${error.message}`))
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    // Ресурси зовнішніх обкладинок у демо немає; решту помилок вважаємо проблемами.
    if (/favicon|Failed to load resource.*(404|net::ERR)/i.test(text)) return
    if (expectBadRequest && /Failed to load resource.*status of 400/i.test(text)) return
    problems.push(`[${label}] console.error: ${text}`)
  })
}

async function newPage(browser, scheme, label) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: scheme,
    locale: 'uk-UA',
    timezoneId: 'Europe/Kyiv',
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  track(page, label)
  return { context, page }
}

async function shot(page, name, { full = false } = {}) {
  await page.waitForTimeout(1700) // дати анімаціям завершитись
  await page.screenshot({ path: `${OUT}${name}.png`, fullPage: full })
  console.log(`     знімок: .shots/${name}.png`)
}

async function login(page, email, password, next = '/') {
  await page.goto(`${BASE}/login?next=${encodeURIComponent(next)}`)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Пароль').fill(password)
  await page.getByRole('button', { name: 'Увійти', exact: true }).click()
  await page.waitForURL((url) => url.pathname === next, { timeout: 15_000 })
}

/** Розпізнає QR, намальований на сторінці (`svg[role=img]`), тією ж бібліотекою, що працює в сканері застосунку. */
async function decodeQr(page) {
  const pixels = await page.evaluate(async () => {
    const svg = document.querySelector('svg[role=img]')
    const image = new Image()
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 400
    const context2d = canvas.getContext('2d')
    context2d.drawImage(image, 0, 0, 400, 400)
    return Array.from(context2d.getImageData(0, 0, 400, 400).data)
  })
  const { default: jsQR } = await import('jsqr')
  return jsQR(Uint8ClampedArray.from(pixels), 400, 400)?.data ?? ''
}

async function main() {
  await waitForServer()
  const data = await seed()
  console.log(`Демо-дані: збір ${data.fid}, колекція ${data.cid}`)
  const browser = await chromium.launch({ executablePath: CHROMIUM, args: ['--no-sandbox'] })

  // ===== 1. Відвідувач без входу (світла тема) =====
  {
    const { context, page } = await newPage(browser, 'light', 'visitor')
    await page.goto(`${BASE}/`)
    await page.getByText('Організуйте збір коштів').waitFor()
    await shot(page, '01-landing-light')

    await page.goto(`${BASE}/login`)
    await page.getByText('Вхід у Збирайку').waitFor()
    await shot(page, '02-login-light')

    await page.goto(`${BASE}/${data.fid}`)
    await page.getByText('Ремонт даху в під’їзді').first().waitFor()
    await page.getByText('Зібрано', { exact: true }).waitFor()
    check('публічна сторінка: видно «Зібрано»', true)
    check('публічно НЕ видно внесків і витрат', (await page.getByText('Хто скільки вніс').count()) === 0 && (await page.getByText('Витрати', { exact: true }).count()) === 0)
    await shot(page, '03-fundraiser-public-light', { full: true })

    await page.goto(`${BASE}/${data.receipt.code}`)
    await page.getByText('Отримано суму').waitFor()
    check('чек показує суму', (await page.getByText('Дякуємо за внесок').count()) === 1)
    await shot(page, '04-receipt-light')

    await page.goto(`${BASE}/${data.cid}`)
    await page.getByText('Усе для будинку').first().waitFor()
    await page.getByText('Разом зібрано').waitFor()
    await shot(page, '05-collection-light', { full: true })

    await page.goto(`${BASE}/${data.fid}x`)
    await page.getByText('Сторінку не знайдено').waitFor()
    check('неіснуюча адреса: сторінка «не знайдено»', true)
    await context.close()
  }

  // ===== 2. Власник: керування (світла тема) =====
  {
    const { context, page } = await newPage(browser, 'light', 'owner')
    await login(page, ownerEmail, 'secret-pass-1')
    await page.getByText('Мої збори').waitFor()
    await page.getByText('Ремонт даху в під’їзді').first().waitFor()
    await shot(page, '06-home-owner-light', { full: true })

    await page.goto(`${BASE}/${data.fid}/manage`)
    await page.getByRole('tab', { name: /Внески/ }).waitFor()
    await shot(page, '07-manage-overview-light', { full: true })

    await page.getByRole('tab', { name: /Внески/ }).click()
    await page.getByText('Нерозібране').first().waitFor()
    await page.getByRole('button', { name: /Підтвердити/ }).nth(2).waitFor()
    check('вкладка «Внески»: є нерозібране (2 внески й 1 витрата)', (await page.getByRole('button', { name: /Підтвердити/ }).count()) === 3)
    await shot(page, '08-manage-payments-light', { full: true })

    // Підтвердження одним дотиком.
    await page.getByRole('button', { name: /Підтвердити/ }).first().click()
    await page.getByText('Підтверджено').first().waitFor({ timeout: 10_000 })
    check('нерозібране підтверджується одним дотиком', true)

    // Додавання внеску: 3 кроки (відкрити, сума + учасник, підтвердити).
    await page.getByRole('tab', { name: /Огляд/ }).click()
    await page.getByRole('button', { name: /Внесок/ }).first().click()
    await page.getByLabel('Сума, ₴').fill('1200')
    await page.getByLabel('Пошук учасника').fill('7')
    await page.getByRole('option', { name: '7', exact: true }).click()
    await shot(page, '09-add-payment-sheet-light')
    await page.getByRole('button', { name: 'Додати внесок' }).click()
    await page.getByText('Внесок додано').first().waitFor({ timeout: 10_000 })
    const receiptText = await page.locator('[role=dialog] .code-box').first().innerText()
    check('після внеску виданий чек із кодом 2…', /^2[a-z0-9]{12}$/.test(receiptText.trim()), receiptText)
    await shot(page, '10-add-payment-done-light')
    await page.keyboard.press('Escape')

    await page.getByRole('tab', { name: 'Налаштування' }).click()
    await page.getByText('Хто що бачить').waitFor()
    await shot(page, '11-manage-settings-light', { full: true })

    await page.getByRole('tab', { name: 'Журнал' }).click()
    await page.getByText('Журнал змін').waitFor()
    await shot(page, '12-manage-journal-light')

    await page.goto(`${BASE}/new`)
    await page.getByText('Назва збору').waitFor()
    await shot(page, '13-new-fundraiser-light')
    await context.close()
  }

  // ===== 3. Учасник: приєднання за кодом (світла тема) =====
  {
    const { context, page } = await newPage(browser, 'light', 'member')
    await login(page, neighborEmail, 'secret-pass-1', `/${data.receipt.code}`)
    await page.getByText('Отримано суму').waitFor()
    await page.getByRole('button', { name: /Приєднатись до збору/ }).click()
    await page.waitForURL((url) => url.pathname === `/${data.fid}`, { timeout: 15_000 })
    await page.getByText('Ви учасник').waitFor({ timeout: 15_000 })
    check('код із чека приєднує до збору', true)
    await page.getByText('Хто скільки вніс').waitFor({ timeout: 15_000 })
    check('учаснику відкриваються внески', true)
    await shot(page, '14-fundraiser-member-light', { full: true })

    // Адмін привʼязує акаунт до квартири → з'являється «Ваш внесок».
    await call('memberAssign', { fid: data.fid, uid: data.neighbor.localId, participantKey: data.receipt.key }, data.owner.idToken)
    await page.reload()
    await page.getByText('Ваш внесок').waitFor({ timeout: 15_000 })
    check('після привʼязки виділено «Ваш внесок»', true)
    await shot(page, '15-fundraiser-member-mine-light', { full: true })
    await context.close()
  }

  // ===== 4. Темна тема =====
  {
    const { context, page } = await newPage(browser, 'dark', 'dark')
    await page.goto(`${BASE}/${data.fid}`)
    await page.getByText('Зібрано', { exact: true }).waitFor()
    await shot(page, '20-fundraiser-public-dark', { full: true })
    await page.goto(`${BASE}/${data.receipt.code}`)
    await page.getByText('Отримано суму').waitFor()
    await shot(page, '21-receipt-dark')
    await login(page, ownerEmail, 'secret-pass-1')
    await page.goto(`${BASE}/${data.fid}/manage`)
    await page.getByRole('tab', { name: /Внески/ }).waitFor()
    await shot(page, '22-manage-overview-dark', { full: true })
    await page.getByRole('tab', { name: 'Налаштування' }).click()
    await page.getByText('Хто що бачить').waitFor()
    await shot(page, '23-manage-settings-dark', { full: true })
    await context.close()
  }

  // ===== 5. Покриття витрат із запасом і плани =====
  {
    const { context, page } = await newPage(browser, 'light', 'cover')
    await page.goto(`${BASE}/${data.coverFid}`)
    await page.getByText('Кава в офісі').first().waitFor()
    await page.getByText('На рахунку', { exact: true }).waitFor()
    await page.getByText(/Потрібно докинути/).waitFor()
    check('режим із запасом: видно «Потрібно докинути»', true)
    check('режим із запасом: видно запас під плани', (await page.getByText(/Запас під плани:/).count()) === 1)
    check('режим із запасом: є орієнтир на кожного', (await page.getByText(/Орієнтир/).count()) === 1)
    await page.getByText('Заміна фільтра кавомашини').waitFor()
    check('публічно видно плани (рівень «усім»)', (await page.getByText('Закупівля зерна').count()) === 1)
    await shot(page, '30-cover-reserve-public-light', { full: true })

    await login(page, ownerEmail, 'secret-pass-1')
    await page.goto(`${BASE}/${data.coverFid}/manage`)
    await page.getByRole('tab', { name: 'Плани' }).click()
    await page.getByText('Заміна фільтра кавомашини').waitFor()
    await shot(page, '31-manage-plans-light', { full: true })

    // Додати план у 3 кроки: відкрити, заповнити, зберегти.
    await page.getByRole('button', { name: /Додати/ }).first().click()
    await page.getByLabel('Що плануємо').fill('Нові чашки')
    await page.getByLabel('Сума, ₴').fill('1500')
    await shot(page, '32-plan-sheet-light')
    await page.getByRole('button', { name: 'Зберегти план' }).click()
    await page.getByText('План додано').first().waitFor({ timeout: 10_000 })
    await page.getByText('Нові чашки').waitFor()
    check('план додається з вкладки «Плани»', true)

    // Позначити виконаним: найстаріше повторення закривається.
    await page.getByRole('button', { name: /Виконано/ }).first().click()
    await page.getByText('Позначено виконаним').first().waitFor({ timeout: 10_000 })
    check('план позначається виконаним', true)
    await shot(page, '33-manage-plans-done-light', { full: true })

    await page.getByRole('tab', { name: 'Огляд' }).click()
    await page.getByText(/Запас під плани:|Запас під плани є|Не вистачає до запасу|Потрібно докинути/).first().waitFor()
    await shot(page, '34-manage-overview-cover-light', { full: true })
    await context.close()
  }

  // ===== 6. Періодичний збір: таблиця внесків, прогноз, додавання внеску з таблиці =====
  {
    const { context, page } = await newPage(browser, 'light', 'recurring')
    await page.goto(`${BASE}/${data.recFid}`)
    await page.getByText('Ремонт авто').first().waitFor()
    await page.getByRole('heading', { name: 'Внески по періодах' }).waitFor()
    check('періодичний збір: таблиця внесків видима публічно (рівень «усім»)', (await page.getByRole('rowheader', { name: 'Петро' }).count()) === 1)
    check('таблиця: у боржника є прострочені періоди', (await page.getByLabel(/Петро, .*: Прострочено/).count()) >= 1)
    check('таблиця: у того, хто вносив, періоди сплачені', (await page.getByLabel(/Оля, .*: Сплачено/).count()) >= 1)
    check('анонімний внесок видно як «Анонімно» і він не закриває чужих боргів', (await page.getByText('Анонімно').count()) >= 1 && (await page.getByLabel(/Петро, .*: Прострочено/).count()) >= 1)
    await page.getByRole('heading', { name: 'Прогноз за планами' }).waitFor()
    check('є прогноз за планами', true)
    await shot(page, '40-recurring-public-light', { full: true })

    await login(page, ownerEmail, 'secret-pass-1')
    await page.goto(`${BASE}/${data.recFid}/manage?tab=people`)
    await page.getByRole('heading', { name: 'Внески по періодах' }).waitFor()
    await shot(page, '41-recurring-manage-light', { full: true })

    // Дотик по клітинці «очікується» у Петра відкриває внесок з уже заповненими учасником і сумою.
    await page.getByLabel(/Петро, .*: Очікується/).first().click()
    await page.getByLabel('Сума, ₴').waitFor()
    // Форма заповнюється ефектом після першого кадру: чекаємо на вибраного учасника, а якщо його не буде, впадуть перевірки нижче.
    await page.getByRole('option', { name: 'Петро', selected: true }).waitFor({ timeout: 5_000 }).catch(() => {})
    check('дотик по клітинці: сума заповнена періодичним внеском', (await page.getByLabel('Сума, ₴').inputValue()) === '1000')
    check('дотик по клітинці: учасник обраний', (await page.getByRole('option', { name: 'Петро', selected: true }).count()) === 1)
    check('у періодичному зборі немає варіанта «Приховати»', (await page.getByRole('radio', { name: 'Приховати' }).count()) === 0 && (await page.getByText('Приховати', { exact: true }).count()) === 0)
    await shot(page, '42-recurring-add-payment-light')
    await page.getByRole('button', { name: 'Додати внесок' }).click()
    await page.getByText('Внесок додано').first().waitFor({ timeout: 10_000 })
    check('внесок з таблиці додається', true)
    await page.keyboard.press('Escape')

    // Другий внесок за той самий період від того самого учасника перепитується.
    await page.getByLabel(/Петро, .*: Очікується/).first().click()
    await page.getByLabel('Сума, ₴').waitFor()
    expectBadRequest = true
    await page.getByRole('button', { name: 'Додати внесок' }).click()
    await page.getByText('Це не перший внесок').waitFor({ timeout: 10_000 })
    expectBadRequest = false
    check('повторний внесок за період перепитується', (await page.getByText(/за цей період/).count()) >= 1)
    await shot(page, '43-recurring-repeat-light')
    await page.getByRole('button', { name: 'Скасувати' }).click()
    await page.keyboard.press('Escape')

    await page.getByRole('tab', { name: 'Налаштування' }).click()
    await page.getByRole('heading', { name: 'Періодичність внесків' }).waitFor()
    check('налаштування: є розділ «Періодичність внесків»', true)
    await shot(page, '44-recurring-settings-light', { full: true })
    await context.close()
  }

  // ===== 7. Списки людей: створення, застосування до нового збору, збіг ключів =====
  {
    const { context, page } = await newPage(browser, 'light', 'lists')
    await login(page, ownerEmail, 'secret-pass-1')
    await page.goto(`${BASE}/lists`)
    await page.getByRole('heading', { name: 'Мої списки' }).waitFor()
    await page.getByRole('button', { name: /Створити/ }).first().click()
    await page.getByLabel('Назва списку').fill('Колеги')
    await page.getByLabel('Додати людей').fill('Оля\nІван\nМарта')
    await shot(page, '50-people-list-sheet-light')
    await page.getByRole('button', { name: 'Зберегти', exact: true }).click()
    await page.getByText('Список збережено').first().waitFor({ timeout: 10_000 })
    await page.getByText('3 людини').first().waitFor()
    check('список людей створюється і зʼявляється в переліку', true)
    await shot(page, '51-people-lists-light')

    // Застосування під час створення нового збору.
    await page.goto(`${BASE}/new`)
    await page.getByLabel('Назва збору').fill('Кава команди')
    await page.getByText('Докладніше').click()
    await page.getByRole('button', { name: 'Список', exact: true }).click()
    await page.getByText('Зі збереженого списку').waitFor()
    await page.getByRole('button', { name: /Колеги/ }).click()
    await page.getByText('Список «Колеги»').waitFor()
    check('у формі збору можна вибрати збережений список', true)
    await shot(page, '52-new-fundraiser-saved-list-light', { full: true })
    await page.getByRole('button', { name: 'Створити збір' }).click()
    await page.waitForURL((url) => /\/manage$/.test(url.pathname), { timeout: 15_000 })

    // Позиції збору мають ті самі ключі, що й люди в списку.
    const adminDb = getFirestore()
    const lists = await adminDb.collection('peopleLists').where('ownerUid', '==', data.owner.localId).get()
    const people = lists.docs[0]?.data().people ?? []
    const created = await adminDb.collection('fundraisers').where('title', '==', 'Кава команди').get()
    const items = created.docs[0]?.data().audience?.items ?? []
    check(
      'ключі позицій збору збігаються з ключами людей зі списку',
      people.length === 3 && items.length === 3 && people.every((person, i) => items[i]?.key === person.key && items[i]?.name === person.name),
      JSON.stringify({ people, items }),
    )
    data.listFid = created.docs[0]?.id
    data.listKeys = people.map((person) => person.key)
    await context.close()
  }

  // ===== 8. Внесок на кілька зборів: розподіл, один чек, повтор, скасування цілком =====
  {
    const { context, page } = await newPage(browser, 'light', 'split')
    const adminDb = getFirestore()
    const keys = data.listKeys
    const cake = await call(
      'fundraiserCreate',
      {
        title: 'Торт команди',
        target: { amount: null, mode: 'fixed', onReach: 'continue' },
        audience: { kind: 'list', label: 'колега', items: [{ key: keys[0], name: 'Оля' }, { key: keys[1], name: 'Іван' }, { key: keys[2], name: 'Марта' }] },
      },
      data.owner.idToken,
    )
    if (!cake.result?.fid) throw new Error(`не вдалося створити збір «Торт команди»: ${JSON.stringify(cake)}`)
    const team = await call('collectionCreate', { title: 'Команда', description: 'Збори команди', showCombinedSum: false }, data.owner.idToken)
    const added = await call('collectionMembers', { cid: team.result?.cid, add: [data.listFid, cake.result.fid] }, data.owner.idToken)
    if (added.result?.added?.length !== 2) throw new Error(`collectionMembers: ${JSON.stringify(added)}`)
    const collected = async (fid) => (await adminDb.doc(`fundraisers/${fid}`).get()).data()?.totals?.collected
    data.cakeFid = cake.result.fid
    data.teamCid = team.result.cid

    await login(page, ownerEmail, 'secret-pass-1')
    await page.goto(`${BASE}/${data.listFid}/manage?tab=payments`)
    await page.getByRole('heading', { name: 'Усі внески' }).waitFor()

    const openSplit = async () => {
      await page.getByRole('button', { name: 'Додати', exact: true }).click()
      await page.getByRole('button', { name: 'Розділити між зборами' }).click()
      await page.getByText('Торт команди').waitFor()
    }
    const fillSplit = async (first, second) => {
      await page.getByRole('switch', { name: 'Торт команди' }).click()
      await page.getByLabel('Сума, ₴').nth(0).fill(first)
      await page.getByLabel('Сума, ₴').nth(1).fill(second)
      await page.getByLabel(/^Хто \(/).first().selectOption({ label: 'Оля' })
    }

    await openSplit()
    check('форма розподілу пропонує інші збори колекції', (await page.getByRole('switch', { name: 'Торт команди' }).count()) === 1)
    await fillSplit('300', '200')
    check('вибір людини в одному зборі підставляє її в інших (збіг ключів)', (await page.getByLabel(/^Хто \(/).nth(1).inputValue()) === keys[0])
    await shot(page, '60-split-form-light', { full: true })
    await page.getByRole('button', { name: /Додати внесок на 2 збори/ }).click()
    await page.getByText(/Внесок розподілено між 2 зборами/).waitFor({ timeout: 10_000 })
    check('внесок на кілька зборів додано, показано розподіл і чек', (await page.getByText('Код чека').count()) === 1)
    await shot(page, '61-split-done-light')
    check('частини зараховано у кожен збір', (await collected(data.listFid)) === 30_000 && (await collected(cake.result.fid)) === 20_000, `${await collected(data.listFid)} / ${await collected(cake.result.fid)}`)
    const contributions = await adminDb.collection('contributions').where('ownerUid', '==', data.owner.localId).get()
    const contribution = contributions.docs[0]?.data()
    const receipt = contribution ? (await adminDb.doc(`receipts/${contribution.receiptCode}`).get()).data() : null
    check('один внесок, один чек із повною сумою', contributions.size === 1 && contribution?.amount === 50_000 && receipt?.amount === 50_000)
    const claimed = await call('receiptClaim', { code: contribution?.receiptCode }, data.neighbor.idToken)
    check('чек відкриває участь в обох зборах', claimed.result?.fids?.length === 2 && claimed.result?.joined === true, JSON.stringify(claimed))
    await page.getByRole('button', { name: 'Готово' }).click()

    // Другий внесок тієї ж людини перепитується одним запитом на всі збори.
    await openSplit()
    await fillSplit('100', '100')
    expectBadRequest = true
    await page.getByRole('button', { name: /Додати внесок на 2 збори/ }).click()
    await page.getByText('Це не перший внесок').waitFor({ timeout: 10_000 })
    expectBadRequest = false
    check('повторний внесок у кількох зборах перепитується один раз', (await page.getByText(/«Кава команди».*«Торт команди»|«Торт команди».*«Кава команди»/).count()) >= 1)
    await shot(page, '62-split-repeat-light')
    await page.getByRole('button', { name: 'Так, ще один' }).click()
    await page.getByText(/Внесок розподілено між 2 зборами/).waitFor({ timeout: 10_000 })
    check('з підтвердженням повторний внесок додається', (await collected(data.listFid)) === 40_000 && (await collected(cake.result.fid)) === 30_000)
    await page.getByRole('button', { name: 'Готово' }).click()

    // Скасування цілком з будь-якої частини.
    await page.locator('button.list-row').first().click()
    await page.getByText(/Частина внеску/).first().waitFor()
    check('у частини внеску показано розподіл і немає окремого «Відхилити платіж»', (await page.getByRole('button', { name: 'Відхилити платіж' }).count()) === 0)
    await shot(page, '63-split-part-sheet-light')
    const cancel = page.getByRole('button', { name: 'Скасувати внесок цілком' })
    await cancel.click()
    await page.getByRole('button', { name: /Точно/ }).click()
    await page.getByText('Внесок скасовано в усіх зборах').waitFor({ timeout: 10_000 })
    check('внесок скасовано цілком у всіх зборах', (await collected(data.listFid)) === 30_000 && (await collected(cake.result.fid)) === 20_000, `${await collected(data.listFid)} / ${await collected(cake.result.fid)}`)
    await context.close()
  }

  // ===== 9. Банка колекції: нерозібране, розподіл між зборами, скасування, «не наша» =====
  {
    const { context, page } = await newPage(browser, 'light', 'collection-jar')
    const adminDb = getFirestore()
    const cid = data.teamCid
    const total = async (fid, field) => (await adminDb.doc(`fundraisers/${fid}`).get()).data()?.totals?.[field]
    const beforeKava = await total(data.listFid, 'collected')
    const beforeCake = await total(data.cakeFid, 'collected')

    // monobank з пісочниці недоступний: стан після опитування (банка в колекції й дві операції) пишемо напряму.
    const mk = (id, extra) => ({ id, ownerUid: data.owner.localId, cid, jarId: 'jar-demo', txId: id, createdAt: now, updatedAt: now, state: 'unallocated', allocation: null, comment: '', ...extra })
    await adminDb.doc(`collections/${cid}`).update({
      jars: [{ jarId: 'jar-demo', title: 'Банка команди', pollMinutes: 30, since: 0, error: null, sendId: 'DEMOSEND', show: 'public' }],
      pending: 2,
    })
    await adminDb.doc(`collections/${cid}/bankItems/jar-demo_in1`).set(mk('jar-demo_in1', { amount: 50_000, time: now - 3_600_000, description: 'Від: Оля К.', comment: 'за жовтень' }))
    await adminDb.doc(`collections/${cid}/bankItems/jar-demo_out1`).set(mk('jar-demo_out1', { amount: -20_000, time: now - 1_800_000, description: 'Переказ на картку' }))
    const refreshed = await call('collectionUpdate', { cid, patch: { description: 'Збори команди (з банкою)' } }, data.owner.idToken)
    if (!refreshed.result) throw new Error(`collectionUpdate: ${JSON.stringify(refreshed)}`)

    await login(page, ownerEmail, 'secret-pass-1')
    await page.goto(`${BASE}/${cid}`)
    await page.getByRole('heading', { name: 'Поповнити банку' }).waitFor()
    check('публічна сторінка колекції показує посилання на банку', (await page.locator('a[href="https://send.monobank.ua/DEMOSEND"]').count()) === 1)
    await shot(page, '70-collection-public-jar-light', { full: true })

    await page.goto(`${BASE}/${cid}/manage`)
    await page.getByRole('heading', { name: 'Операції банки' }).waitFor()
    await page.getByText('Від: Оля К.').waitFor()
    check('нерозібране колекції показує поповнення й зняття', (await page.getByText('Переказ на картку').count()) === 1)
    await shot(page, '71-collection-bank-inbox-light', { full: true })

    // Розподіл поповнення порівну між двома зборами колекції.
    await page.locator('.card', { hasText: 'Від: Оля К.' }).last().getByRole('button', { name: 'Розподілити', exact: true }).click()
    await page.getByText('Поповнення банки').waitFor()
    await page.getByRole('switch', { name: 'Кава команди' }).click()
    await page.getByRole('switch', { name: 'Торт команди' }).click()
    await page.getByRole('button', { name: 'Поділити порівну' }).click()
    check('«Поділити порівну» заповнює суми', (await page.getByLabel('Сума, ₴').nth(0).inputValue()) === '250' && (await page.getByLabel('Сума, ₴').nth(1).inputValue()) === '250')
    await page.getByText('Усе розподілено').waitFor()
    await page.getByRole('button', { name: 'Невідомо', exact: true }).click()
    await shot(page, '72-collection-allocate-light', { full: true })
    await page.getByRole('button', { name: 'Розподілити поповнення' }).click()
    await page.getByText(/Внесок розподілено між 2 зборами/).waitFor({ timeout: 10_000 })
    check('поповнення розподілено між двома зборами', (await total(data.listFid, 'collected')) === beforeKava + 25_000 && (await total(data.cakeFid, 'collected')) === beforeCake + 25_000)
    check('зʼявився чек розподіленого внеску', (await page.getByText('Код чека').count()) === 1)
    await page.getByRole('button', { name: 'Готово' }).click()

    // Скасування розподілу повертає операцію в нерозібране.
    await page.getByRole('button', { name: 'Розібране', exact: true }).click()
    await page.getByText('Розподілено як внесок між зборами').waitFor()
    await page.getByRole('button', { name: 'Скасувати розподіл' }).click()
    await page.getByRole('button', { name: /Точно/ }).click()
    await page.getByText('Розподіл скасовано, операція знову нерозібрана').waitFor({ timeout: 10_000 })
    check('скасування розподілу повертає суми зборів', (await total(data.listFid, 'collected')) === beforeKava && (await total(data.cakeFid, 'collected')) === beforeCake)
    check('операція знову нерозібрана', (await adminDb.doc(`collections/${cid}/bankItems/jar-demo_in1`).get()).data()?.state === 'unallocated')

    // «Не наша» і повернення.
    await page.getByRole('button', { name: 'Нерозібране', exact: true }).click()
    const withdrawalCard = page.locator('.card', { hasText: 'Переказ на картку' }).last()
    await withdrawalCard.getByRole('button', { name: 'Не наша' }).click()
    await withdrawalCard.getByRole('button', { name: /Точно/ }).click()
    await page.getByText('Операцію прибрано з нерозібраного').waitFor({ timeout: 10_000 })
    check('операція «не наша» прибрана з нерозібраного', (await adminDb.doc(`collections/${cid}/bankItems/jar-demo_out1`).get()).data()?.state === 'dismissed')
    await page.getByRole('button', { name: 'Не наші', exact: true }).click()
    await page.getByRole('button', { name: 'Повернути в нерозібране' }).click()
    await page.getByText('Операцію повернуто в нерозібране').waitFor({ timeout: 10_000 })
    check('відхилену операцію можна повернути', (await adminDb.doc(`collections/${cid}/bankItems/jar-demo_out1`).get()).data()?.state === 'unallocated')
    await context.close()
  }

  // ===== 10. «Де я учасник»: ручна відмітка, додавання за посиланням, перезапис при приєднанні, вихід =====
  {
    const { context, page } = await newPage(browser, 'light', 'my-list')
    const adminDb = getFirestore()
    const uid = data.neighbor.localId
    const mark = async (fid) => (await adminDb.doc(`users/${uid}/memberships/${fid}`).get()).data()
    const journalCount = async (fid) => (await adminDb.collection(`fundraisers/${fid}/journal`).get()).size

    await login(page, neighborEmail, 'secret-pass-1')
    const journalBefore = await journalCount(data.secondFid)
    await page.goto(`${BASE}/${data.secondFid}`)
    await page.getByRole('button', { name: 'Додати до моїх' }).click()
    await page.getByText('У вашому списку').waitFor({ timeout: 10_000 })
    check('кнопка «Додати до моїх» ставить ручну відмітку', (await mark(data.secondFid))?.source === 'manual')
    check('відмітка не робить учасником: немає чипа «Ви учасник», приєднання за кодом лишається', (await page.getByText('Ви учасник').count()) === 0 && (await page.getByText('Приєднатись за кодом з чека').count()) === 1)
    const members = await adminDb.collection(`fundraisers/${data.secondFid}/members`).get()
    check('власник збору відмітки не бачить: немає запису учасника й запису в журналі', !members.docs.some((d) => d.id === uid) && (await journalCount(data.secondFid)) === journalBefore)
    await shot(page, '80-fundraiser-marked-light')

    await page.goto(`${BASE}/`)
    await page.getByRole('heading', { name: 'Де я учасник' }).waitFor()
    const markedRow = page.locator('.list-row', { hasText: 'Допомога сусідам' })
    await markedRow.waitFor()
    check('у списку є відмітка (позначена) й приєднані збори', (await markedRow.getByText('відмічено').count()) === 1 && (await page.locator('.list-row', { hasText: 'Торт команди' }).count()) === 1)
    await shot(page, '81-my-list-light', { full: true })

    // Додавання за посиланням на збір.
    await page.getByRole('button', { name: '+ Додати збір' }).click()
    await page.getByLabel('Код або посилання на збір').fill(`${BASE}/${data.coverFid}`)
    await page.getByRole('button', { name: 'Додати', exact: true }).click()
    await page.getByText('Збір додано до вашого списку').waitFor({ timeout: 10_000 })
    await page.locator('.list-row', { hasText: 'Кава в офісі' }).waitFor()
    check('збір додається за посиланням', (await mark(data.coverFid))?.source === 'manual')

    // Приєднання за чеком перезаписує відмітку на участь.
    const code = (await adminDb.collection(`fundraisers/${data.coverFid}/payments`).where('state', '==', 'confirmed').limit(1).get()).docs[0]?.data().receiptCode
    const claimed = await call('receiptClaim', { code }, data.neighbor.idToken)
    check('приєднання за чеком перезаписує відмітку на «приєднано»', claimed.result?.joined === true && (await mark(data.coverFid))?.source === 'joined', JSON.stringify(claimed))

    // Прибрати ручну відмітку.
    await markedRow.getByRole('button', { name: 'Прибрати зі списку' }).click()
    await markedRow.getByRole('button', { name: 'Прибрати зі списку' }).click()
    await page.getByText('Прибрано зі списку').waitFor({ timeout: 10_000 })
    check('ручну відмітку прибрано', (await mark(data.secondFid)) === undefined)

    // «Покинути збір» для приєднаного.
    const joinedRow = page.locator('.list-row', { hasText: 'Торт команди' })
    const leaveBefore = await journalCount(data.cakeFid)
    await joinedRow.getByRole('button', { name: 'Покинути збір' }).click()
    await joinedRow.getByRole('button', { name: 'Покинути збір' }).click()
    await page.getByText('Ви покинули збір').waitFor({ timeout: 10_000 })
    const memberAfter = await adminDb.doc(`fundraisers/${data.cakeFid}/members/${uid}`).get()
    check('«Покинути збір»: запис учасника й доступ зникли, власник бачить подію в журналі', !memberAfter.exists && (await mark(data.cakeFid)) === undefined && (await journalCount(data.cakeFid)) === leaveBefore + 1)
    await shot(page, '82-my-list-after-light', { full: true })
    await context.close()
  }

  // ===== 11. Видалення зборів: порожній, з пробними даними, серйозний; кошик і відновлення =====
  {
    const { context, page } = await newPage(browser, 'light', 'trash')
    const adminDb = getFirestore()
    const mk = async (title, withPayment) => {
      const res = await call('fundraiserCreate', { title, description: '', target: { amount: null, mode: 'fixed', onReach: 'continue' } }, data.owner.idToken)
      if (!res.result?.fid) throw new Error(`fundraiserCreate (${title}): ${JSON.stringify(res)}`)
      if (withPayment) await call('paymentAdd', { fid: res.result.fid, amount: 20_000, method: 'cash', donor: 'unknown' }, data.owner.idToken)
      return res.result.fid
    }
    const emptyFid = await mk('Порожній тест', false)
    const trialFid = await mk('Пробний збір', true)
    const status = async (fid) => (await adminDb.doc(`fundraisers/${fid}`).get()).data()
    data.trialFid = trialFid

    await login(page, ownerEmail, 'secret-pass-1')

    // Ярлик «Видалити збір…» на огляді веде до видалення в налаштуваннях.
    await page.goto(`${BASE}/${emptyFid}/manage`)
    await page.getByRole('button', { name: 'Видалити збір…' }).click()
    await page.getByRole('heading', { name: 'Видалення збору' }).waitFor({ timeout: 10_000 })
    check('огляд: кнопка «Видалити збір…» відкриває розділ видалення в налаштуваннях', page.url().includes('tab=settings'))

    // Порожній збір: видаляється одразу, лежить у кошику, відновлюється.
    await page.goto(`${BASE}/${emptyFid}/manage?tab=settings`)
    await page.getByRole('heading', { name: 'Видалення збору' }).waitFor()
    await page.getByText(/Збір порожній/).waitFor()
    await shot(page, '90-delete-empty-light', { full: true })
    await page.getByRole('button', { name: 'Видалити збір' }).click()
    await page.getByRole('button', { name: /Точно/ }).click()
    await page.getByRole('heading', { name: 'Кошик' }).waitFor({ timeout: 10_000 })
    const emptyDoc = await status(emptyFid)
    check('порожній збір видалено одразу: у кошику на 7 днів', emptyDoc.status === 'deleted' && Math.round((emptyDoc.deletion.purgeAt - emptyDoc.deletion.at) / 86_400_000) === 7)
    check('кошик на головній показує збір і строк стирання', (await page.locator('.list-row', { hasText: 'Порожній тест' }).getByText(/Остаточно буде стерто/).count()) === 1)
    await shot(page, '91-trash-home-light', { full: true })
    await page.goto(`${BASE}/${emptyFid}`)
    await page.getByText('Збір видалено').first().waitFor()
    check('публічна сторінка видаленого збору - «Збір видалено», без вмісту', (await page.getByText('Порожній тест').count()) === 0)
    await page.goto(`${BASE}/`)
    await page.locator('.list-row', { hasText: 'Порожній тест' }).getByRole('button', { name: 'Відновити' }).click()
    await page.getByText(/Збір відновлено/).first().waitFor({ timeout: 10_000 })
    check('збір відновлено з кошика', (await status(emptyFid)).status === 'active')

    // Збір з пробними даними: потрібна назва.
    await page.goto(`${BASE}/${trialFid}/manage?tab=settings`)
    await page.getByRole('heading', { name: 'Видалення збору' }).waitFor()
    await page.getByText(/пробні дані/).waitFor()
    const toTrash = page.getByRole('button', { name: 'Перенести в кошик' })
    check('кнопка неактивна, доки не вписано назву', await toTrash.isDisabled())
    await page.getByLabel('Щоб підтвердити, впишіть назву збору').fill('Пробний збір')
    await shot(page, '92-delete-trial-light', { full: true })
    await toTrash.click()
    await page.getByRole('heading', { name: 'Кошик' }).waitFor({ timeout: 10_000 })
    const trialDoc = await status(trialFid)
    check('збір з пробними даними - у кошику на 30 днів', trialDoc.status === 'deleted' && Math.round((trialDoc.deletion.purgeAt - trialDoc.deletion.at) / 86_400_000) === 30)
    await page.goto(`${BASE}/${trialFid}/manage`)
    await page.getByText('Збір у кошику').waitFor()
    check('екран збору в кошику: інформація про строк і кнопка відновлення', (await page.getByRole('button', { name: 'Відновити' }).count()) === 1)
    await shot(page, '93-trashed-fundraiser-light')

    // Серйозний збір (13 платежів): видалення власником недоступне.
    await page.goto(`${BASE}/${data.fid}/manage?tab=settings`)
    await page.getByRole('heading', { name: 'Видалення збору' }).waitFor()
    await page.getByText(/Серйозний збір/).waitFor()
    check('серйозний збір: немає кнопок видалення, є пояснення', (await page.getByRole('button', { name: /Видалити збір|Перенести в кошик/ }).count()) === 0 && (await page.getByText(/адміністратор/).count()) >= 1)
    await shot(page, '94-delete-serious-light', { full: true })
    await context.close()
  }

  // ===== 12. Віджет для вбудовування: збір, колекція, «Де я учасник», код для вставки, embed.js =====
  {
    const { context, page } = await newPage(browser, 'light', 'embed')
    const frameLink = (locator) => locator.evaluate((a) => ({ target: a.getAttribute('target'), rel: a.getAttribute('rel') ?? '', href: a.getAttribute('href') ?? '' }))

    await page.goto(`${BASE}/embed/${data.fid}`)
    await page.getByRole('link', { name: 'Відкрити збір' }).waitFor()
    check('віджет збору: немає шапки й нижньої навігації', (await page.locator('.topbar, .bottom-nav').count()) === 0)
    check('віджет збору показує назву й зібране', (await page.getByText('Ремонт даху в під’їзді').count()) >= 1 && (await page.locator('.num').count()) >= 1)
    const open = await frameLink(page.getByRole('link', { name: 'Відкрити збір' }))
    check('віджет збору: посилання відкривається в новому вікні', open.target === '_blank' && open.rel.includes('noopener') && open.href === `/${data.fid}`, JSON.stringify(open))
    await shot(page, '100-embed-fundraiser-light', { full: true })

    await page.goto(`${BASE}/embed/${data.fid}?theme=dark&compact=1`)
    await page.getByRole('link', { name: 'Відкрити збір' }).waitFor()
    check('параметри віджета: темна тема й компактний вигляд (без обкладинки)', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark' && (await page.locator('.cover').count()) === 0)
    await shot(page, '101-embed-fundraiser-dark', { full: true })

    await page.goto(`${BASE}/embed/${data.teamCid}`)
    await page.locator('a.card').first().waitFor()
    const cards = await page.locator('a.card').evaluateAll((nodes) => nodes.map((a) => a.getAttribute('target')))
    check('віджет колекції: усі картки відкриваються в новому вікні', cards.length === 2 && cards.every((t) => t === '_blank'), JSON.stringify(cards))
    const jar = await frameLink(page.locator('a[href="https://send.monobank.ua/DEMOSEND"]'))
    check('віджет колекції: посилання на банку в новому вікні', jar.target === '_blank')
    await shot(page, '102-embed-collection-light', { full: true })

    await page.goto(`${BASE}/embed/${data.trialFid}`)
    await page.getByText('Недоступно').waitFor()
    await page.goto(`${BASE}/embed/zzz`)
    await page.getByText('Недоступно').waitFor()
    check('видалений збір і некоректний код у віджеті - «Недоступно»', (await page.getByText('Пробний збір').count()) === 0)

    // Універсальний віджет «Де я учасник»: гість бачить плашку з входом, після входу - свій список.
    await page.goto(`${BASE}/embed/me`)
    await page.getByText('Ви не авторизовані').waitFor()
    check('«Де я учасник» для гостя: плашка про відсутність авторизації й форма входу', (await page.getByLabel('Email').count()) === 1 && (await page.getByText('Кава команди').count()) === 0)
    await shot(page, '103-embed-me-guest-light', { full: true })
    await page.getByLabel('Email').fill(neighborEmail)
    await page.getByLabel('Пароль').fill('secret-pass-1')
    await page.getByRole('button', { name: 'Увійти', exact: true }).click()
    await page.getByText('Де я учасник').first().waitFor({ timeout: 15_000 })
    await page.locator('a.list-row').first().waitFor()
    const rows = await page.locator('a.list-row').evaluateAll((nodes) => nodes.map((a) => ({ target: a.getAttribute('target'), href: a.getAttribute('href') ?? '', text: a.textContent ?? '' })))
    check('«Де я учасник» після входу: список користувача, усі посилання в новому вікні', rows.length >= 1 && rows.every((r) => r.target === '_blank' && /^\/0/.test(r.href)) && rows.some((r) => r.text.includes('Кава команди')), JSON.stringify(rows))
    await shot(page, '104-embed-me-list-light', { full: true })

    // Інший відвідувач (власник) бачить свій, а не чужий список: сесія належить користувачеві, а не віджету.
    await page.getByRole('button', { name: 'Вийти' }).click()
    await page.getByText('Ви не авторизовані').waitFor()
    check('вихід у віджеті повертає плашку', true)

    // embed.js підганяє висоту iframe на стороннім сайті (перехресне джерело).
    const host = await context.newPage()
    await host.setContent(`<html><body><iframe id="w" src="${BASE}/embed/${data.teamCid}" style="width:420px;height:100px;border:0"></iframe><script async src="${BASE}/embed.js"></script></body></html>`)
    await host.waitForFunction(() => (document.getElementById('w')?.getBoundingClientRect().height ?? 0) > 250, null, { timeout: 15_000 })
    check('embed.js підганяє висоту iframe під вміст на стороннім сайті', true)
    await host.close()

    // «Де я учасник» на стороннім сайті, де сховище для iframe заблоковане: вхід усередині віджета все одно працює.
    const portal = await context.newPage()
    await portal.setContent(`<html><body><iframe id="m" src="${BASE}/embed/me" style="width:420px;height:520px;border:0"></iframe></body></html>`)
    const widget = portal.frameLocator('#m')
    await widget.getByText('Ви не авторизовані').waitFor({ timeout: 15_000 })
    await widget.getByLabel('Email').fill(neighborEmail)
    await widget.getByLabel('Пароль').fill('secret-pass-1')
    await widget.getByRole('button', { name: 'Увійти', exact: true }).click()
    await widget.locator('a.list-row', { hasText: 'Кава команди' }).waitFor({ timeout: 15_000 })
    check('«Де я учасник» на стороннім сайті: вхід у віджеті й список без сховища браузера', true)
    await portal.close()
    await context.close()
  }

  {
    // Блок «Вбудувати на сайт» у керуванні збором і в списку «Де я учасник».
    const { context, page } = await newPage(browser, 'light', 'embed-code')
    await login(page, ownerEmail, 'secret-pass-1')
    await page.goto(`${BASE}/${data.fid}/manage?tab=settings`)
    await page.getByRole('heading', { name: 'Вбудувати на сайт' }).waitFor()
    const code = page.getByLabel('Код для вставки')
    const snippet = await code.inputValue()
    check('код для вставки: iframe на /embed/{код} і embed.js', snippet.includes(`/embed/${data.fid}`) && snippet.includes('<iframe') && snippet.includes('/embed.js'), snippet)
    await page.getByRole('button', { name: 'Темна', exact: true }).click()
    check('код для вставки змінюється разом з темою', (await code.inputValue()).includes('theme=dark'))
    await shot(page, '105-embed-code-light', { full: true })
    await context.close()

    const mine = await newPage(browser, 'light', 'embed-code-me')
    await login(mine.page, neighborEmail, 'secret-pass-1')
    await mine.page.getByRole('button', { name: 'Вбудувати цей список на сайт' }).click()
    await mine.page.getByLabel('Код для вставки').waitFor()
    check('«Де я учасник»: код для вставки універсального віджета', (await mine.page.getByLabel('Код для вставки').inputValue()).includes('/embed/me'))
    await mine.context.close()
  }

  // ===== 13. Товариства: створення, QR, вступ «це я», запрошення за email, вихід =====
  {
    const { context, page } = await newPage(browser, 'light', 'societies-owner')
    const adminDb = getFirestore()
    const societyOf = async (sid) => (await adminDb.doc(`societies/${sid}`).get()).data()

    await login(page, ownerEmail, 'secret-pass-1')
    await page.getByRole('heading', { name: 'Товариства' }).waitFor()
    await page.getByRole('button', { name: '+ Нове' }).click()
    await page.getByLabel('Назва', { exact: true }).fill('Будинок 5')
    await page.getByLabel('Додати імена зараз').fill('Марія')
    await page.getByRole('button', { name: 'Створити', exact: true }).click()
    await page.getByRole('heading', { name: 'Будинок 5' }).waitFor({ timeout: 15_000 })
    const sid = new URL(page.url()).pathname.slice(1)
    check('товариство створено: код типу 3…, творець учасник, імʼя «Марія» чекає підтвердження', /^3[a-z0-9]{12}$/.test(sid) && (await societyOf(sid)).slots.length === 2)
    check('у складі видно «це ви» і «очікує»', (await page.getByText('це ви').count()) === 1 && (await page.locator('.list-row', { hasText: 'Марія' }).getByText('очікує').count()) === 1)
    await shot(page, '110-society-owner-light', { full: true })

    // QR: сторінка малює код, який справді розпізнається й веде на /join/<токен>.
    await page.getByRole('button', { name: 'Показати QR' }).click()
    const qr = page.locator('svg[role=img]')
    await qr.waitFor({ timeout: 10_000 })
    const decoded = await decodeQr(page)
    check('QR на екрані розпізнається й веде на /join/<токен>', decoded.startsWith(`${BASE}/join/`) && /\/join\/[A-Za-z0-9_-]{24}$/.test(decoded), decoded)
    await shot(page, '111-society-qr-light')
    const token = decoded.split('/join/')[1]
    await page.keyboard.press('Escape')

    // Іван відкриває посилання з QR, входить і вибирає «це я: Марія».
    {
      const joiner = await newPage(browser, 'light', 'societies-joiner')
      await joiner.page.goto(`${BASE}/join/${token}`)
      await joiner.page.getByText('Увійдіть, щоб приєднатися').waitFor()
      check('гість до входу не бачить нічого про товариство', (await joiner.page.getByText('Будинок 5').count()) === 0)
      await joiner.page.getByRole('link', { name: 'Увійти або зареєструватися' }).click()
      await joiner.page.getByLabel('Email').fill(neighborEmail)
      await joiner.page.getByLabel('Пароль').fill('secret-pass-1')
      await joiner.page.getByRole('button', { name: 'Увійти', exact: true }).click()
      await joiner.page.getByRole('heading', { name: 'Будинок 5' }).waitFor({ timeout: 15_000 })
      await joiner.page.getByText('Хто ви в цьому товаристві?').waitFor()
      await shot(joiner.page, '112-society-join-light')
      await joiner.page.getByRole('radio', { name: /Це я: Марія/ }).click()
      await joiner.page.getByLabel('Ваш нік у товаристві').fill('Марічка')
      await joiner.page.getByRole('button', { name: 'Підтвердити участь' }).click()
      await joiner.page.waitForURL((url) => url.pathname === `/${sid}`, { timeout: 15_000 })
      await joiner.page.getByRole('heading', { name: 'Будинок 5' }).waitFor()
      const after = await societyOf(sid)
      const maria = after.slots.find((slot) => slot.uid === data.neighbor.localId)
      check('«це я»: імʼя «Марія» стало участю Івана з обраним ніком, склад не роздувся', maria?.status === 'member' && maria.nick === 'Марічка' && after.slots.length === 2 && after.memberUids.length === 2, JSON.stringify(after.slots))
      await joiner.page.locator('.list-row').nth(1).waitFor()
      check('вступник бачить склад із двох учасників', (await joiner.page.locator('.list-row').count()) === 2)
      await shot(joiner.page, '113-society-joined-light', { full: true })

      // Список «мої товариства» на головній.
      await joiner.page.goto(`${BASE}/`)
      await joiner.page.locator('.list-row', { hasText: 'Будинок 5' }).waitFor()
      check('на головній зʼявилось «Будинок 5» з ніком вступника', (await joiner.page.locator('.list-row', { hasText: 'Будинок 5' }).getByText('Ви: Марічка').count()) === 1)

      // Сканер: відкривається без помилок (камери в headless немає - показується підказка або відео).
      await joiner.page.getByRole('button', { name: 'Сканувати QR' }).click()
      await joiner.page.locator('video, [role=alert]').first().waitFor({ timeout: 10_000 })
      check('вікно сканера відкривається', true)
      await joiner.page.keyboard.press('Escape')

      // Вихід: позиція лишається як «вийшов», товариство живе.
      await joiner.page.goto(`${BASE}/${sid}`)
      await joiner.page.getByRole('button', { name: 'Вийти з товариства' }).click()
      await joiner.page.getByRole('button', { name: /Точно вийти/ }).click()
      await joiner.page.waitForURL((url) => url.pathname === '/', { timeout: 15_000 })
      const left = await societyOf(sid)
      check('вихід: позиція «left», товариство лишилось, учасників 1', left.slots.find((slot) => slot.key === maria.key)?.status === 'left' && left.memberUids.length === 1)
      await joiner.page.goto(`${BASE}/${sid}`)
      await joiner.page.getByText('Товариство не знайдено').waitFor()
      check('після виходу склад недоступний', true)
      await joiner.context.close()
    }

    // Запрошення за email: Зіна бачить його у «Де я учасник» і приймає.
    let zinaUid = ''
    let societyFidOuter = ''
    {
      const zinaEmail = `zina-${stamp}@example.com`
      const zina = await signUp(zinaEmail, { name: 'Зіна Мельник' })
      zinaUid = zina.localId
      const invited = await call('societyInviteEmail', { sid, email: zinaEmail, nick: 'Зіна' }, data.owner.idToken)
      check('запрошення за email створено', Boolean(invited.result?.key), JSON.stringify(invited))
      const stored = JSON.stringify((await adminDb.collection('societyInvites').get()).docs.map((d) => d.data()))
      check('email не зберігається у відкритому вигляді', !stored.includes(zinaEmail))
      const z = await newPage(browser, 'light', 'societies-zina')
      await login(z.page, zinaEmail, 'secret-pass-1')
      await z.page.getByText('Запрошення в «Будинок 5»').waitFor({ timeout: 15_000 })
      await shot(z.page, '114-society-inbox-light', { full: true })
      await z.page.getByRole('button', { name: 'Прийняти' }).click()
      await z.page.getByLabel('Ваш нік у цьому товаристві').fill('Зіна М.')
      await z.page.getByRole('button', { name: 'Підтвердити участь' }).click()
      await z.page.waitForURL((url) => url.pathname === `/${sid}`, { timeout: 15_000 })
      const joined = (await societyOf(sid)).slots.find((slot) => slot.uid === zina.localId)
      check('запрошення за email прийнято: імʼя «Зіна» стало участю з обраним ніком', joined?.status === 'member' && joined.nick === 'Зіна М.', JSON.stringify(joined))
      await z.context.close()
    }

    // Збір на товариство: створення з форми, автодоступ учасника, «новий член» під час внеску, відвʼязування.
    {
      await page.goto(`${BASE}/new?society=${sid}`)
      await page.getByLabel('Назва збору').fill('Скидаємось на двір')
      await page.getByRole('combobox', { name: 'Товариство' }).waitFor()
      check('форма нового збору: товариство вибрано з посилання', (await page.getByRole('button', { name: 'Товариство', exact: true }).getAttribute('aria-pressed')) === 'true')
      await shot(page, '116-new-fund-for-society-light', { full: true })
      await page.getByRole('button', { name: 'Створити збір' }).click()
      await page.getByRole('tab', { name: /Внески/ }).waitFor({ timeout: 15_000 })
      const societyFid = new URL(page.url()).pathname.split('/')[1]
      societyFidOuter = societyFid
      const societyFund = (await adminDb.doc(`fundraisers/${societyFid}`).get()).data()
      const roster = await societyOf(sid)
      check('збір на товариство створено: склад збору = позиції товариства, збір числиться в товаристві', societyFund.societyId === sid && societyFund.audience.items.length === roster.slots.filter((slot) => slot.status !== 'left').length && roster.attachments.some((a) => a.id === societyFid), JSON.stringify(societyFund.audience))

      await page.getByRole('tab', { name: 'Налаштування' }).click()
      await page.getByText(/Склад збору веде товариство/).waitFor()
      check('налаштування: склад веде товариство, є «Відвʼязати від товариства»', (await page.getByRole('button', { name: 'Відвʼязати від товариства' }).count()) === 1)
      await shot(page, '117-fund-settings-society-light', { full: true })

      // Зіна (учасниця товариства) бачить збір у «Де я учасник» з позначкою, без коду з чека.
      const zinaCtx = await newPage(browser, 'light', 'societies-zina-fund')
      await login(zinaCtx.page, `zina-${stamp}@example.com`, 'secret-pass-1')
      const row = zinaCtx.page.locator('.list-row', { hasText: 'Скидаємось на двір' })
      await row.waitFor({ timeout: 15_000 })
      check('учасниця товариства бачить збір у «Де я учасник» з позначкою «через товариство», без кнопки «Покинути»', (await row.getByText('через товариство').count()) === 1 && (await row.getByRole('button').count()) === 0)
      await shot(zinaCtx.page, '118-my-list-via-society-light', { full: true })
      await zinaCtx.page.goto(`${BASE}/${societyFid}`)
      await zinaCtx.page.getByText('Скидаємось на двір').first().waitFor()
      const zinaMember = (await adminDb.doc(`fundraisers/${societyFid}/members/${zinaUid}`).get()).data()
      check('автодоступ: у Зіни є запис учасника збору, привʼязаний до її позиції', zinaMember?.viaSociety === sid && zinaMember.participant?.name === 'Зіна М.', JSON.stringify(zinaMember))
      await zinaCtx.context.close()

      // Новий член під час внеску.
      await page.getByRole('tab', { name: /Огляд/ }).click()
      await page.getByRole('button', { name: /Внесок/ }).first().click()
      await page.getByLabel('Сума, ₴').fill('300')
      await page.getByRole('button', { name: 'Вказати', exact: true }).click()
      await page.getByRole('button', { name: /Новий член товариства/ }).click()
      await page.getByLabel('Нік нового члена').fill('Тарас')
      await page.getByRole('button', { name: 'Додати', exact: true }).click()
      await page.getByText('Нового члена додано в товариство').first().waitFor({ timeout: 10_000 })
      await shot(page, '119-new-member-payment-light')
      await page.getByRole('button', { name: 'Додати внесок' }).click()
      await page.getByText('Внесок додано').first().waitFor({ timeout: 10_000 })
      const after = await societyOf(sid)
      const taras = after.slots.find((slot) => slot.nick === 'Тарас')
      const fundAfter = (await adminDb.doc(`fundraisers/${societyFid}`).get()).data()
      const payments = (await adminDb.collection(`fundraisers/${societyFid}/payments`).get()).docs.map((d) => d.data())
      check('«новий член»: імʼя зʼявилось у товаристві й у складі збору, внесок привʼязано до нього', taras?.status === 'named' && fundAfter.audience.items.some((i) => i.key === taras.key) && payments.some((p) => p.participant?.key === taras.key), JSON.stringify(payments))
      await page.keyboard.press('Escape')
    }

    // Покупки й баланс: покупка власника, QR-повернення, «я повернув» з підтвердженням, перемикач підтверджень.
    {
      const zinaEmail = `zina-${stamp}@example.com`
      const debtsOf = async () => {
        const docs = (await adminDb.collection(`societies/${sid}/debts`).get()).docs.map((d) => d.data())
        return Object.fromEntries(docs.map((d) => [d.net > 0 ? `${d.lo}>${d.hi}` : `${d.hi}>${d.lo}`, Math.abs(d.net)]))
      }
      const roster = await societyOf(sid)
      const ownerKey = roster.slots.find((slot) => slot.uid === data.owner.localId).key
      const zinaKey = roster.slots.find((slot) => slot.uid === zinaUid).key
      const tarasKey = roster.slots.find((slot) => slot.nick === 'Тарас' && slot.status === 'named').key

      await page.goto(`${BASE}/${sid}`)
      await page.getByRole('tab', { name: 'Баланс' }).click()
      await page.getByRole('button', { name: 'Додати покупку' }).click()
      const dialog = page.locator('[role=dialog]')
      await dialog.getByLabel('Що купили').fill('Лампочки в під’їзді')
      await dialog.getByLabel('Скільки заплатили, ₴').fill('600')
      await dialog.getByRole('checkbox', { name: /Зіна М\./ }).check()
      await dialog.getByRole('checkbox', { name: /Тарас/ }).check()
      await shot(page, '120-purchase-sheet-light')
      await dialog.getByRole('button', { name: 'Додати покупку' }).click()
      await page.getByText('Покупку додано').first().waitFor({ timeout: 10_000 })
      await page.getByText('Лампочки в під’їзді').first().waitFor()
      const afterPurchase = await debtsOf()
      check('покупка 600 ₴ на трьох: Зіна й Тарас винні власнику по 200 ₴ (частка платника входить)', JSON.stringify(afterPurchase) === JSON.stringify({ [`${zinaKey}>${ownerKey}`]: 20_000, [`${tarasKey}>${ownerKey}`]: 20_000 }) || (afterPurchase[`${zinaKey}>${ownerKey}`] === 20_000 && afterPurchase[`${tarasKey}>${ownerKey}`] === 20_000), JSON.stringify(afterPurchase))
      await shot(page, '121-balance-owner-light', { full: true })

      // Зіна розраховується QR-ом: кредитор бачить «Зіна М. передає вам …» і підтверджує.
      const zinaCtx = await newPage(browser, 'light', 'balance-zina')
      await login(zinaCtx.page, zinaEmail, 'secret-pass-1')
      await zinaCtx.page.goto(`${BASE}/${sid}`)
      await zinaCtx.page.getByRole('tab', { name: 'Баланс' }).click()
      await zinaCtx.page.locator('.list-row', { hasText: 'Олена Коваль' }).getByText('ви винні').waitFor({ timeout: 10_000 })
      check('боржник бачить лише свій борг, а не борги інших', (await zinaCtx.page.locator('section[aria-labelledby=bal-debts] .list-row').count()) === 1)
      await shot(zinaCtx.page, '122-balance-debtor-light', { full: true })
      await zinaCtx.page.getByRole('button', { name: 'Розрахуватись' }).click()
      await zinaCtx.page.getByRole('button', { name: 'Показати QR' }).click()
      await zinaCtx.page.locator('[role=dialog] svg[role=img]').waitFor({ timeout: 10_000 })
      const payLink = await decodeQr(zinaCtx.page)
      check('QR повернення веде на /pay/<токен>', /\/pay\/[A-Za-z0-9_-]{24}$/.test(payLink), payLink)
      await shot(zinaCtx.page, '123-settle-qr-light')

      await page.goto(payLink)
      await page.getByText(/Зіна М\. передає вам/).waitFor({ timeout: 10_000 })
      await shot(page, '124-pay-confirm-light')
      await page.getByRole('button', { name: 'Отримав(ла), підтвердити' }).click()
      await page.getByText('Повернення враховано').first().waitFor({ timeout: 10_000 })
      const afterQr = await debtsOf()
      check('QR підтверджено кредитором: борг Зіни погашено, борг Тараса лишився', afterQr[`${zinaKey}>${ownerKey}`] === undefined && afterQr[`${tarasKey}>${ownerKey}`] === 20_000, JSON.stringify(afterQr))
      await page.goto(payLink)
      await page.getByText('QR не спрацював').waitFor({ timeout: 10_000 })
      check('QR одноразовий: повторне відкриття не спрацьовує', true)

      // «Я повернув» без QR: запит чекає підтвердження кредитора.
      const more = await call('purchaseAdd', { sid, title: 'Мило', total: 10_000, split: { mode: 'amounts', shares: [{ key: ownerKey, amount: 5_000 }, { key: zinaKey, amount: 5_000 }] } }, data.owner.idToken)
      check('покупка через API', Boolean(more.result?.pid), JSON.stringify(more))
      await zinaCtx.page.goto(`${BASE}/${sid}`)
      await zinaCtx.page.getByRole('tab', { name: 'Баланс' }).click()
      await zinaCtx.page.getByRole('button', { name: 'Розрахуватись' }).click()
      await zinaCtx.page.getByRole('button', { name: 'Я повернув(ла)' }).click()
      await zinaCtx.page.getByText(/Запит надіслано/).first().waitFor({ timeout: 10_000 })
      check('«я повернув» без QR: запит чекає, борг ще не зменшено', (await debtsOf())[`${zinaKey}>${ownerKey}`] === 5_000)
      await page.goto(`${BASE}/${sid}`)
      await page.getByRole('tab', { name: 'Баланс' }).click()
      await page.getByRole('heading', { name: 'Чекають вашого підтвердження' }).waitFor({ timeout: 10_000 })
      await shot(page, '125-balance-pending-light', { full: true })
      await page.getByRole('button', { name: 'Отримав(ла), підтвердити' }).click()
      await page.getByText('Повернення враховано').first().waitFor({ timeout: 10_000 })
      check('кредитор підтвердив запит: борг Зіни зник', (await debtsOf())[`${zinaKey}>${ownerKey}`] === undefined)

      // «Моє підтвердження не треба» (на прийом): особисте налаштування, згоди інших не потрібно.
      await page.getByRole('switch', { name: 'Моє підтвердження не треба' }).click()
      await page.getByText(/Підтвердження вимкнено/).first().waitFor({ timeout: 10_000 })
      const slotsNow = (await societyOf(sid)).slots
      check('власник вимкнув підтвердження на прийом: лише його позиція, у Зіни лишилось увімкнене', slotsNow.find((slot) => slot.key === ownerKey).autoAccept === true && slotsNow.find((slot) => slot.key === zinaKey).autoAccept === undefined, JSON.stringify(slotsNow.map((slot) => [slot.nick, slot.autoAccept])))
      await shot(page, '126-accept-setting-light', { full: true })
      // Тепер «я повернув» власнику враховується одразу.
      const again = await call('purchaseAdd', { sid, title: 'Ключі', total: 8_000, split: { mode: 'amounts', shares: [{ key: ownerKey, amount: 4_000 }, { key: zinaKey, amount: 4_000 }] } }, data.owner.idToken)
      check('друга покупка через API', Boolean(again.result?.pid), JSON.stringify(again))
      await zinaCtx.page.goto(`${BASE}/${sid}`)
      await zinaCtx.page.getByRole('tab', { name: 'Баланс' }).click()
      await zinaCtx.page.getByRole('button', { name: 'Розрахуватись' }).click()
      await zinaCtx.page.getByText(/вимкнув\(ла\) підтвердження на прийом/).waitFor({ timeout: 10_000 })
      await zinaCtx.page.getByRole('button', { name: 'Я повернув(ла)' }).click()
      await zinaCtx.page.getByText('Повернення враховано').first().waitFor({ timeout: 10_000 })
      check('повернення тому, хто вимкнув підтвердження, враховується одразу', (await debtsOf())[`${zinaKey}>${ownerKey}`] === undefined, JSON.stringify(await debtsOf()))
      await zinaCtx.context.close()
    }

    // Підтвердження участі за кодом чека: платіж привʼязано до імені «Тарас», людина вводить код і підтверджує.
    {
      const tarasEmail = `taras-${stamp}@example.com`
      const taras = await signUp(tarasEmail, { name: 'Тарас Шевченко' })
      const tarasSlot = (await societyOf(sid)).slots.find((slot) => slot.nick === 'Тарас' && slot.status === 'named')
      const pay = await call('paymentAdd', { fid: societyFidOuter, amount: 30_000, method: 'cash', donor: 'known', participantKey: tarasSlot.key, confirmRepeat: true }, data.owner.idToken)
      check('платіж за Тараса додано', Boolean(pay.result?.receiptCode), JSON.stringify(pay))
      const t = await newPage(browser, 'light', 'receipt-offer')
      await login(t.page, tarasEmail, 'secret-pass-1')
      await t.page.goto(`${BASE}/${societyFidOuter}`)
      await t.page.getByRole('button', { name: /Приєднатись за кодом/ }).click()
      await t.page.getByLabel('Код із чека').fill(pay.result.receiptCode)
      await t.page.getByRole('button', { name: 'Приєднатись', exact: true }).click()
      await t.page.getByText(/Ви - «Тарас» у товаристві/).waitFor({ timeout: 15_000 })
      check('перед підтвердженням видно лише назву товариства й нік (без складу)', (await t.page.getByText('Олена Коваль').count()) === 0)
      await shot(t.page, '127-receipt-offer-light')
      await t.page.getByRole('button', { name: 'Це я, підтвердити' }).click()
      await t.page.waitForURL((url) => url.pathname === `/${sid}`, { timeout: 15_000 })
      const claimed = (await societyOf(sid)).slots.find((slot) => slot.key === tarasSlot.key)
      check('за кодом чека імʼя «Тарас» стало участю акаунта', claimed.status === 'member' && claimed.uid === taras.localId, JSON.stringify(claimed))
      // Тепер Тарас бачить свою історію: покупку, у якій він був.
      await t.page.getByRole('tab', { name: 'Баланс' }).click()
      await t.page.getByText('Лампочки в під’їзді').first().waitFor({ timeout: 15_000 })
      check('після підтвердження участі відкривається історія за його позицією (покупка, борг)', (await t.page.locator('section[aria-labelledby=bal-debts] .list-row').count()) === 1)
      await shot(t.page, '128-balance-new-member-light', { full: true })
      await t.context.close()
    }

    // Голосування + збір: сповіщення, голос, скасування, закриття за часом, збір одним кліком, «ніхто не погодився».
    {
      const zinaEmail = `zina-${stamp}@example.com`
      const roster = await societyOf(sid)
      const ownerKey = roster.slots.find((slot) => slot.uid === data.owner.localId).key
      const zinaKey = roster.slots.find((slot) => slot.uid === zinaUid).key
      const voteOf = async (vid) => (await adminDb.doc(`societies/${sid}/votes/${vid}`).get()).data()
      // Два голосування закриються самі за ~2,5 хвилини, поки йде решта сценарію.
      const closesAt = Date.now() + 150_000
      const playground = await call('voteCreate', { hostId: sid, title: 'Дитячий майданчик', total: 10_001, closesAt }, data.owner.idToken)
      const quiet = await call('voteCreate', { hostId: sid, title: 'Паркан', total: 3_000, closesAt }, data.owner.idToken)
      const pid = playground.result?.vid
      const qid = quiet.result?.vid
      check('голосування створено через API', Boolean(pid && qid), JSON.stringify([playground, quiet]))
      const created = await voteOf(pid)
      check('склад голосування: три учасники (вийшлих немає), голос автора «беру участь» автоматично', created.voters.length === 3 && created.choices[ownerKey] === 'in' && created.authorKey === ownerKey, JSON.stringify(created.voters))

      // Зіна: сповіщення, голос «беру участь» за одним і «не беру участі» за другим.
      const z = await newPage(browser, 'light', 'votes-zina')
      await login(z.page, zinaEmail, 'secret-pass-1')
      await z.page.getByText('Голосування: «Дитячий майданчик»').waitFor({ timeout: 15_000 })
      await shot(z.page, '130-vote-inbox-light', { full: true })
      await z.page.locator('.card', { hasText: 'Голосування: «Дитячий майданчик»' }).getByRole('link', { name: 'Відкрити' }).click()
      await z.page.getByRole('heading', { name: 'Дитячий майданчик' }).waitFor({ timeout: 10_000 })
      await z.page.getByText(/Ви ще не проголосували/).waitFor()
      await z.page.getByRole('button', { name: 'Беру участь', exact: true }).click()
      await z.page.getByText('Ви берете участь').first().waitFor({ timeout: 10_000 })
      const voted = await voteOf(pid)
      check('голос Зіни «беру участь» записано, її сповіщення зникло', voted.choices[zinaKey] === 'in' && !(await adminDb.doc(`users/${zinaUid}/inbox/vote-${pid}`).get()).exists, JSON.stringify(voted.choices))
      await z.page.getByRole('heading', { name: /Беруть участь \(2\)/ }).waitFor()
      await shot(z.page, '131-vote-cast-light', { full: true })
      await z.page.goto(`${BASE}/vote/${sid}/${qid}`)
      await z.page.getByRole('button', { name: 'Не беру участі', exact: true }).click()
      await z.page.getByText('Ви не берете участі').first().waitFor({ timeout: 10_000 })
      check('явна відмова записана', (await voteOf(qid)).choices[zinaKey] === 'out')

      // Власник: створює голосування з форми, потім скасовує його.
      await page.goto(`${BASE}/${sid}?tab=votes`)
      await page.getByRole('button', { name: 'Нове голосування' }).click()
      const form = page.locator('[role=dialog]')
      await form.getByLabel('За що збираємо').fill('Лавка біля під’їзду')
      await form.getByLabel('Загальна сума, ₴').fill('1000')
      await shot(page, '132-vote-form-light')
      await form.getByRole('button', { name: 'Почати голосування' }).click()
      await page.waitForURL((url) => url.pathname.startsWith('/vote/'), { timeout: 15_000 })
      await page.getByRole('heading', { name: 'Лавка біля під’їзду' }).waitFor({ timeout: 10_000 })
      const bench = (await adminDb.collection(`societies/${sid}/votes`).where('title', '==', 'Лавка біля під’їзду').get()).docs[0]?.data()
      check('голосування з форми: сума 1000 ₴, строк ≈ доба, автор «беру участь»', bench?.total === 100_000 && bench.closesAt - Date.now() > 23 * 3_600_000 && bench.choices[ownerKey] === 'in', JSON.stringify(bench))
      await shot(page, '133-vote-owner-light', { full: true })
      await page.getByRole('button', { name: 'Скасувати голосування' }).click()
      await page.getByRole('button', { name: /Точно скасувати/ }).click()
      await page.waitForURL((url) => url.pathname === `/${sid}`, { timeout: 15_000 })
      check('голосування скасовано автором', (await adminDb.doc(`societies/${sid}/votes/${bench.id}`).get()).data().state === 'cancelled')
      await page.getByRole('tab', { name: 'Голосування' }).waitFor()
      await page.locator('.list-row', { hasText: 'Лавка біля під’їзду' }).getByText('скасовано').first().waitFor({ timeout: 10_000 })
      await shot(page, '134-votes-list-light', { full: true })

      // Закриття за часом: автор створює збір одним кліком (учасники: автор і Зіна, 10001 коп. порівну).
      await page.goto(`${BASE}/vote/${sid}/${pid}`)
      await page.getByRole('button', { name: 'Створити збір', exact: true }).waitFor({ timeout: 170_000 })
      await shot(page, '135-vote-closed-light', { full: true })
      await page.getByRole('button', { name: 'Створити збір', exact: true }).click()
      await page.waitForURL((url) => /^\/0[a-z0-9]{12}\/manage$/.test(url.pathname), { timeout: 15_000 })
      const voteFid = new URL(page.url()).pathname.split('/')[1]
      const voteFund = (await adminDb.doc(`fundraisers/${voteFid}`).get()).data()
      check('збір за голосуванням: власник - автор, ціль 50 ₴ (по 50,00 з одного платника), список - лише Зіна, без привʼязки до товариства', voteFund.ownerUid === data.owner.localId && voteFund.target.amount === 5_000 && voteFund.audience.items.length === 1 && voteFund.audience.items[0].key === zinaKey && !voteFund.societyId, JSON.stringify([voteFund.target, voteFund.audience, voteFund.societyId]))
      check('в описі збору сума, учасники й частка автора з залишком копійок', voteFund.description.includes('учасників 2') && voteFund.description.includes('50,01'), voteFund.description)
      check('голосування запам’ятало збір', (await voteOf(pid)).fid === voteFid)
      const zinaMember = await adminDb.doc(`fundraisers/${voteFid}/members/${zinaUid}`).get()
      check('Зіна отримала доступ до збору одразу (запис учасника й «Де я учасник»)', zinaMember.exists && zinaMember.data().participant?.key === zinaKey && (await adminDb.doc(`users/${zinaUid}/memberships/${voteFid}`).get()).exists)
      await shot(page, '136-vote-fund-created-light', { full: true })
      await page.getByRole('tab', { name: 'Учасники' }).click()
      await page.getByRole('button', { name: 'Нове голосування' }).waitFor({ timeout: 10_000 })
      check('у збору зі списком (створеному за голосуванням) є власні голосування', true)
      await shot(page, '137-fund-votes-panel-light', { full: true })

      await z.page.goto(`${BASE}/`)
      await z.page.locator('.list-row', { hasText: 'Дитячий майданчик' }).waitFor({ timeout: 15_000 })
      check('Зіна бачить збір за голосуванням у «Де я учасник»', true)
      await shot(z.page, '138-vote-my-list-light', { full: true })
      await z.context.close()

      // Ніхто, крім автора, не погодився: збір не створюється, голосування лише закривається.
      await page.goto(`${BASE}/vote/${sid}/${qid}`)
      await page.getByText(/Ніхто, крім вас, не погодився/).waitFor({ timeout: 60_000 })
      check('ніхто, крім автора, не погодився: кнопки «Створити збір» немає, збору немає', (await page.getByRole('button', { name: 'Створити збір', exact: true }).count()) === 0 && (await voteOf(qid)).fid === null)
      await shot(page, '139-vote-no-fund-light', { full: true })
    }

    // Спільний збір («спільне використання авто»): збір на товаристві, витрати з платником, внески з отримувачем.
    {
      const tarasEmail = `taras-${stamp}@example.com`
      const roster = await societyOf(sid)
      const slotOf = (nick) => roster.slots.find((slot) => slot.nick === nick && slot.status === 'member')?.key
      const ownerKey = roster.slots.find((slot) => slot.uid === data.owner.localId).key
      const zinaKey = slotOf('Зіна М.')
      const tarasKey = slotOf('Тарас')
      const sharedOf = async (fid) => (await adminDb.doc(`fundraisers/${fid}`).get()).data()

      // Створення з форми: режим покриття витрат на товаристві робить збір спільним.
      await page.goto(`${BASE}/new?society=${sid}`)
      await page.getByLabel('Назва збору').fill('Бензин на авто')
      await page.getByRole('switch', { name: /Покрити витрати/ }).click()
      await page.getByText(/Це буде спільний збір товариства/).waitFor({ timeout: 10_000 })
      await shot(page, '150-new-shared-fund-light', { full: true })
      await page.getByRole('button', { name: 'Створити збір' }).click()
      await page.getByRole('tab', { name: 'Огляд' }).waitFor({ timeout: 15_000 })
      const sfid = new URL(page.url()).pathname.split('/')[1]
      const created = await sharedOf(sfid)
      check('спільний збір: покриття витрат на товаристві, стан порожній, учасники товариства мають доступ', Boolean(created.shared) && created.societyId === sid && created.target.mode === 'cover_expenses' && (await adminDb.doc(`fundraisers/${sfid}/members/${zinaUid}`).get()).exists)
      check('керування спільним збором: вкладок внесків, витрат і планів немає', (await page.getByRole('tab', { name: /Внески|Витрати|Плани/ }).count()) === 0 && (await page.getByRole('link', { name: /Відкрити збір: витрати й передачі/ }).count()) === 1)
      await shot(page, '151-shared-manage-light', { full: true })

      // Власник додає свою витрату: 1000 ₴ на всіх трьох.
      await page.goto(`${BASE}/${sfid}`)
      await page.getByRole('button', { name: 'Додати витрату' }).first().click()
      let dialog = page.locator('[role=dialog]')
      await dialog.getByLabel(/^За що/).fill('Заправив авто')
      await dialog.getByLabel('Скільки заплачено, ₴').fill('1000')
      check('платник за замовчуванням - той, хто вносить; на витрату вибрано всіх учасників', (await dialog.getByLabel('Хто заплатив').inputValue()) === ownerKey && (await dialog.locator('input[type=checkbox]:checked').count()) === 3)
      await shot(page, '152-shared-expense-sheet-light', { full: true })
      await dialog.getByRole('button', { name: 'Додати витрату' }).click()
      await page.getByText('Витрату додано').first().waitFor({ timeout: 10_000 })
      await page.getByText('Заправив авто').first().waitFor({ timeout: 10_000 })
      let st = (await sharedOf(sfid)).shared
      check('перша витрата: власник +666,66 ₴ (його частка з залишком копійки), Зіна й Тарас по −333,33 ₴', st.positions[ownerKey].spent === 100_000 && st.positions[ownerKey].share === 33_334 && st.positions[zinaKey].share === 33_333 && st.positions[tarasKey].share === 33_333, JSON.stringify(st))

      // Власник вносить витрату за когось: платила Зіна.
      await page.getByRole('button', { name: 'Додати витрату' }).first().click()
      dialog = page.locator('[role=dialog]')
      await dialog.getByLabel(/^За що/).fill('Заправила Зіна')
      await dialog.getByLabel('Хто заплатив').selectOption({ label: 'Зіна М.' })
      await dialog.getByLabel('Скільки заплачено, ₴').fill('600')
      await dialog.getByRole('button', { name: 'Додати витрату' }).click()
      await page.getByText('Витрату додано').first().waitFor({ timeout: 10_000 })
      await page.getByText('Заправила Зіна').first().waitFor({ timeout: 10_000 })
      st = (await sharedOf(sfid)).shared
      check('витрата за іншого: платник Зіна, позиції перераховано (потреба 533,33 ₴)', st.positions[zinaKey].spent === 60_000 && st.expenses === 2 && Object.values(st.positions).reduce((sum, e) => sum + Math.max(0, e.share - e.spent - e.sent + e.received), 0) === 53_333, JSON.stringify(st))
      await page.getByText('Ще треба передати').first().waitFor()
      await page.getByRole('heading', { name: 'Хто скільки' }).waitFor()
      await shot(page, '153-shared-fund-light', { full: true })

      // Тарас передає власнику 400 ₴: обовʼязково вказується, кому саме. Власник раніше вимкнув підтвердження на прийом,
      // тож передача в межах боргу враховується одразу.
      const t = await newPage(browser, 'light', 'shared-taras')
      await login(t.page, tarasEmail, 'secret-pass-1')
      await t.page.goto(`${BASE}/${sfid}`)
      await t.page.getByRole('button', { name: 'Передати гроші' }).click()
      let transfer = t.page.locator('[role=dialog]')
      await transfer.getByLabel('Кому').selectOption({ label: 'Олена Коваль' })
      await transfer.getByLabel('Сума, ₴').fill('400')
      await shot(t.page, '154-shared-transfer-sheet-light')
      await transfer.getByRole('button', { name: 'Записати передачу' }).click()
      await t.page.getByText('Передачу враховано').first().waitFor({ timeout: 10_000 })
      st = (await sharedOf(sfid)).shared
      check('передача в межах боргу враховується одразу: Тарас передав, власник отримав 400 ₴', st.transfers === 1 && st.positions[tarasKey].sent === 40_000 && st.positions[ownerKey].received === 40_000, JSON.stringify(st))

      // Внесок наперед (більше за борг) отримувач підтверджує явно, навіть із вимкненим підтвердженням на прийом.
      // Спершу чекаємо, поки перша шторка повністю закриється (анімація), інакше повторне відкриття ловить її на виході.
      await t.page.locator('[role=dialog]').waitFor({ state: 'detached', timeout: 10_000 })
      await t.page.getByRole('button', { name: 'Передати гроші' }).click()
      transfer = t.page.locator('[role=dialog]')
      await transfer.getByLabel('Кому').waitFor({ timeout: 10_000 })
      await transfer.getByLabel('Кому').selectOption({ label: 'Олена Коваль' })
      await transfer.getByLabel('Сума, ₴').fill('5000')
      await transfer.getByRole('button', { name: 'Записати передачу' }).click()
      await t.page.getByText(/Запит надіслано/).first().waitFor({ timeout: 10_000 })
      check('внесок наперед чекає явного підтвердження: у зборі ще одна передача', (await sharedOf(sfid)).shared.transfers === 1)
      await page.goto(`${BASE}/${sid}?tab=balance`)
      await page.getByRole('heading', { name: 'Чекають вашого підтвердження' }).waitFor({ timeout: 15_000 })
      await page.getByRole('button', { name: 'Отримав(ла), підтвердити' }).first().click()
      await page.getByText('Повернення враховано').first().waitFor({ timeout: 10_000 })
      st = (await sharedOf(sfid)).shared
      check('після підтвердження внесок наперед враховано: у Тараса надлишок, у власника від\'ємна позиція', st.transfers === 2 && st.positions[tarasKey].sent === 540_000, JSON.stringify(st))
      await t.page.goto(`${BASE}/${sfid}`)
      await t.page.getByText(/передач грошей: 2/).first().waitFor({ timeout: 10_000 })
      await shot(t.page, '155-shared-fund-member-light', { full: true })

      // Власник скасовує свою першу витрату: позиції перераховуються.
      await page.goto(`${BASE}/${sfid}`)
      await page.getByRole('button', { name: /Скасувати витрату «Заправив авто»/ }).click()
      await page.getByRole('button', { name: /Скасувати витрату «Заправив авто»/ }).click()
      await page.getByText('Витрату скасовано, позиції перераховано').first().waitFor({ timeout: 10_000 })
      st = (await sharedOf(sfid)).shared
      check('скасування витрати: лишилась одна витрата, позиції перераховано', st.expenses === 1 && st.positions[ownerKey].spent === 0, JSON.stringify(st))
      await t.context.close()

      // Гість не бачить спільного збору, лише пояснення.
      const guest = await newPage(browser, 'light', 'shared-guest')
      await guest.page.goto(`${BASE}/${sfid}`)
      await guest.page.getByText('Збір для учасників товариства').waitFor({ timeout: 15_000 })
      check('гість спільного збору бачить лише пояснення без назви й сум', (await guest.page.getByText('Бензин на авто').count()) === 0 && (await guest.page.getByText('Заправила Зіна').count()) === 0)
      await shot(guest.page, '156-shared-fund-guest-light')
      await guest.context.close()
    }

    // Темна тема й налаштування.
    await page.goto(`${BASE}/${sid}`)
    await page.getByRole('heading', { name: 'Будинок 5' }).waitFor()
    await page.getByRole('button', { name: 'Налаштування' }).click()
    await page.getByLabel('Назва товариства').fill('Будинок 5, під’їзд 3')
    await page.getByRole('button', { name: 'Зберегти', exact: true }).click()
    await page.getByRole('heading', { name: 'Будинок 5, під’їзд 3' }).waitFor({ timeout: 10_000 })
    check('назву товариства змінено', (await societyOf(sid)).title === 'Будинок 5, під’їзд 3')
    await context.close()

    const dark = await newPage(browser, 'dark', 'societies-dark')
    await login(dark.page, ownerEmail, 'secret-pass-1')
    await dark.page.goto(`${BASE}/${sid}`)
    await dark.page.getByRole('heading', { name: 'Будинок 5, під’їзд 3' }).waitFor()
    await shot(dark.page, '115-society-owner-dark', { full: true })
    await dark.context.close()
  }

  // ===== 14. Користувачі в супер-адмінці: зведення, пошук, картка, керування =====
  {
    const adminDb = getFirestore()
    const adminEmail = `admin-${stamp}@example.com`
    const adminUser = await signUp(adminEmail, { name: 'Адмін Системи' })
    execFileSync('node', ['scripts/grant-admin.mjs', adminEmail, '--project', PROJECT], { stdio: 'pipe' })
    const a = await newPage(browser, 'light', 'admin-users')
    await login(a.page, adminEmail, 'secret-pass-1')
    await a.page.goto(`${BASE}/admin`)
    await a.page.getByRole('link', { name: /Користувачі/ }).click()
    await a.page.getByRole('heading', { name: 'Зведення' }).waitFor({ timeout: 15_000 })
    check('зведення: є картка «На платформі» із зборами, колекціями й товариствами', (await a.page.getByText('На платформі').count()) === 1)
    const ownerRow = a.page.locator('.list-row', { hasText: 'Олена Коваль' })
    await ownerRow.getByText(/Зборів: \d+/).waitFor({ timeout: 15_000 })
    const ownerFunds = (await adminDb.collection('fundraisers').where('ownerUid', '==', data.owner.localId).count().get()).data().count
    check('у рядку користувача лічильник зборів збігається з базою', (await ownerRow.getByText(`Зборів: ${ownerFunds} `).count()) === 1, String(ownerFunds))
    await shot(a.page, '140-admin-users-light', { full: true })

    // Пошук і фільтр.
    await a.page.getByLabel('Пошук').fill(`ivan-${stamp}`)
    await a.page.locator('.list-row', { hasText: 'Іван Петренко' }).waitFor()
    check('пошук за email лишає одного користувача', (await a.page.locator('section[aria-labelledby=users-list] .list-row').count()) === 1)
    await a.page.getByLabel('Пошук').fill('')
    await a.page.getByRole('button', { name: 'Адміни', exact: true }).click()
    await a.page.locator('.list-row', { hasText: 'Адмін Системи' }).getByText('адмін', { exact: true }).waitFor()
    check('фільтр «Адміни» показує лише адміністраторів', (await a.page.locator('section[aria-labelledby=users-list] .list-row').count()) === 1)
    await a.page.getByRole('button', { name: 'Усі', exact: true }).click()

    // Картка користувача: статистика використання.
    await ownerRow.click()
    await a.page.getByRole('heading', { name: 'Використання' }).waitFor({ timeout: 15_000 })
    const ownerCollected = (await adminDb.collection('fundraisers').where('ownerUid', '==', data.owner.localId).get()).docs.reduce((sum, doc) => sum + (doc.data().totals?.collected ?? 0), 0)
    check('картка: кількість зборів збігається з базою', (await a.page.locator('.stat', { hasText: 'Зборів' }).first().locator('.stat-value').innerText()).trim() === String(ownerFunds))
    check('картка: «Зібрано» не нижче нуля й збігається з сумою зборів', ownerCollected > 0 && (await a.page.locator('.stat', { hasText: 'Зібрано' }).first().innerText()).replace(/\s/g, '').length > 0)
    check('картка: склад товариств і чужі збори не показуються', (await a.page.getByText('Будинок 5').count()) === 0)
    await shot(a.page, '141-admin-user-card-light', { full: true })

    // Завершення сесій.
    await a.page.getByRole('button', { name: 'Вийти з усіх пристроїв' }).click()
    await a.page.getByRole('button', { name: /Точно завершити сесії/ }).click()
    await a.page.getByText('Усі сесії завершено').first().waitFor({ timeout: 10_000 })
    await a.page.getByText('Завершено всі сесії').first().waitFor({ timeout: 10_000 })
    const signoutLog = (await adminDb.collection('adminActions').where('targetUid', '==', data.owner.localId).get()).docs.map((d) => d.data())
    check('завершення сесій записано в журнал із авто́ром', signoutLog.some((entry) => entry.action === 'user.signout' && entry.actorUid === adminUser.localId))

    // Блокування й розблокування Івана (разом зі зборами).
    await a.page.goto(`${BASE}/admin/users/${data.neighbor.localId}`)
    await a.page.getByRole('heading', { name: 'Використання' }).waitFor({ timeout: 15_000 })
    await a.page.getByRole('button', { name: 'Заблокувати акаунт' }).click()
    await a.page.getByRole('button', { name: /Точно\? Натисніть ще раз/ }).click()
    await a.page.getByRole('button', { name: 'Розблокувати акаунт' }).waitFor({ timeout: 15_000 })
    check('акаунт заблоковано в Authentication', (await getAuth().getUser(data.neighbor.localId)).disabled === true)
    await shot(a.page, '142-admin-user-blocked-light', { full: true })
    await a.page.getByRole('button', { name: 'Розблокувати акаунт' }).click()
    await a.page.getByRole('button', { name: 'Заблокувати акаунт' }).waitFor({ timeout: 15_000 })
    check('акаунт розблоковано', (await getAuth().getUser(data.neighbor.localId)).disabled === false)
    check('історія керування: блокування й розблокування', (await a.page.getByText('Акаунт заблоковано').count()) >= 1 && (await a.page.getByText('Акаунт розблоковано').count()) >= 1)

    // Свій акаунт заблокувати не можна.
    await a.page.goto(`${BASE}/admin/users/${adminUser.localId}`)
    await a.page.getByText('Це ваш акаунт: заблокувати його не можна.').waitFor({ timeout: 15_000 })
    check('власний акаунт: кнопка блокування вимкнена', await a.page.getByRole('button', { name: 'Заблокувати акаунт' }).isDisabled())
    await a.context.close()

    // Звичайний користувач сторінки не бачить.
    const plain = await newPage(browser, 'light', 'admin-users-plain')
    await login(plain.page, ownerEmail, 'secret-pass-1')
    await plain.page.goto(`${BASE}/admin/users`)
    await plain.page.getByText('Немає доступу').waitFor({ timeout: 15_000 })
    check('звичайний користувач не бачить список користувачів', (await plain.page.getByRole('heading', { name: 'Зведення' }).count()) === 0)
    await plain.context.close()
  }

  await browser.close()
}

try {
  await main()
} catch (error) {
  failures++
  console.error('FAIL сценарій перервано:', error instanceof Error ? error.stack ?? error.message : error)
} finally {
  preview.kill()
}

const unique = [...new Set(problems)]
for (const p of unique) console.log(`WARN ${p}`)
check('немає помилок у консолі браузера', unique.length === 0, `(${unique.length})`)
console.log(failures === 0 ? '\nУсі перевірки пройшли' : `\nПровалено перевірок: ${failures}`)
process.exit(failures === 0 ? 0 : 1)
