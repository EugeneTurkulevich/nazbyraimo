import { describe, expect, it } from 'vitest'
import { EMBED_ME, embedSnippet, embedUrl, parseEmbedParams } from './embed'

const ORIGIN = 'https://nazbyraimo.web.app'

describe('адреса віджета', () => {
  it('за замовчуванням без параметрів', () => {
    expect(embedUrl(ORIGIN, '0abcdefghijkl')).toBe('https://nazbyraimo.web.app/embed/0abcdefghijkl')
  })

  it('тема й компактний вигляд', () => {
    expect(embedUrl(ORIGIN, '1abcdefghijkl', { theme: 'dark', compact: true })).toBe('https://nazbyraimo.web.app/embed/1abcdefghijkl?theme=dark&compact=1')
    expect(embedUrl(ORIGIN, '0abcdefghijkl', { theme: 'auto', compact: true })).toBe('https://nazbyraimo.web.app/embed/0abcdefghijkl?compact=1')
  })

  it('універсальний віджет «Де я учасник» не має компактного режиму', () => {
    expect(embedUrl(ORIGIN, EMBED_ME, { compact: true })).toBe('https://nazbyraimo.web.app/embed/me')
    expect(embedUrl(ORIGIN, EMBED_ME, { theme: 'light' })).toBe('https://nazbyraimo.web.app/embed/me?theme=light')
  })
})

describe('код для вставки', () => {
  it('iframe з висотою й скриптом автопідгонки', () => {
    const html = embedSnippet(ORIGIN, '0abcdefghijkl', 'Ремонт даху', { height: 500 })
    expect(html).toContain('<iframe src="https://nazbyraimo.web.app/embed/0abcdefghijkl"')
    expect(html).toContain('style="width:100%;height:500px;border:0"')
    expect(html).toContain('<script async src="https://nazbyraimo.web.app/embed.js"></script>')
  })

  it('без автопідгонки скрипта немає; висота має мінімум', () => {
    const html = embedSnippet(ORIGIN, '0abcdefghijkl', 'Збір', { autoHeight: false, height: 10 })
    expect(html).not.toContain('<script')
    expect(html).toContain('height:120px')
  })

  it('назва в атрибуті екранується', () => {
    const html = embedSnippet(ORIGIN, '0abcdefghijkl', 'Збір "Весна" <b>&')
    expect(html).toContain('title="Збір &quot;Весна&quot; &lt;b>&amp;"')
    expect(html).not.toContain('<b>')
  })
})

describe('розбір параметрів', () => {
  it('читає тему й compact, зайве ігнорує', () => {
    expect(parseEmbedParams('?theme=dark&compact=1')).toEqual({ theme: 'dark', compact: true })
    expect(parseEmbedParams('?theme=light')).toEqual({ theme: 'light', compact: false })
    expect(parseEmbedParams('?theme=neon&compact=yes&x=1')).toEqual({ theme: 'auto', compact: false })
    expect(parseEmbedParams('')).toEqual({ theme: 'auto', compact: false })
  })
})
