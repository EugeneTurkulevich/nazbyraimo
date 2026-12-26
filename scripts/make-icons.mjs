// Генерує PNG-іконки PWA з web/public/favicon.svg через Chromium (Playwright).
//   npm run icons
import { mkdirSync, readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'

const CHROMIUM = process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome'
const svg = readFileSync(new URL('../web/public/favicon.svg', import.meta.url), 'utf8')
const out = new URL('../web/public/icons/', import.meta.url).pathname
mkdirSync(out, { recursive: true })

// Для maskable-іконки фон розтягується на весь квадрат, а значок зменшується до безпечної зони (80%).
const maskableSvg = svg
  .replace('<rect width="512" height="512" rx="112" fill="url(#g)"/>', '<rect width="512" height="512" fill="url(#g)"/>')
  .replace('<g>', '<g transform="translate(51.2 51.2) scale(0.8)">')

const jobs = [
  { file: 'icon-192.png', size: 192, source: svg },
  { file: 'icon-512.png', size: 512, source: svg },
  { file: 'maskable-512.png', size: 512, source: maskableSvg },
  { file: 'apple-touch-icon.png', size: 180, source: maskableSvg },
]

const browser = await chromium.launch({ executablePath: CHROMIUM })
for (const job of jobs) {
  const page = await browser.newPage({ viewport: { width: job.size, height: job.size } })
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${job.source.replace('<svg ', `<svg width="${job.size}" height="${job.size}" `)}</body></html>`,
  )
  await page.screenshot({ path: `${out}${job.file}`, omitBackground: true })
  await page.close()
  console.log('OK', job.file)
}
await browser.close()
