import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

interface HeaderRule {
  source: string
  headers: { key: string; value: string }[]
}

const config = JSON.parse(readFileSync(resolve(process.cwd(), '..', 'firebase.json'), 'utf8')) as { hosting: { headers: HeaderRule[] } }
const rules = config.hosting.headers
const frameOptions = (source: string) => rules.find((r) => r.source === source)?.headers.find((h) => h.key === 'X-Frame-Options')?.value

describe('заголовки хостингу й вбудовування', () => {
  it('сторінки застосунку не можна обрамляти чужим сайтам', () => {
    for (const source of ['/', '/*', '/*/manage', '/!(embed)/**']) expect(frameOptions(source), source).toBe('SAMEORIGIN')
  })

  it('віджет /embed/** можна вставляти будь-де: заголовка X-Frame-Options там немає', () => {
    const embed = rules.find((r) => r.source === '/embed/**')
    expect(embed).toBeDefined()
    expect(embed?.headers.some((h) => h.key === 'X-Frame-Options')).toBe(false)
    expect(embed?.headers.some((h) => h.key === 'X-Content-Type-Options' && h.value === 'nosniff')).toBe(true)
  })

  it('жодне загальне правило (**) не накладає X-Frame-Options на віджет', () => {
    const catchAll = rules.filter((r) => r.source === '**' || r.source === '/**')
    expect(catchAll.some((r) => r.headers.some((h) => h.key === 'X-Frame-Options'))).toBe(false)
  })
})
