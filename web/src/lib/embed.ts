/** Вбудовування: міні-сторінка `/embed/{код}` для iframe на сторонніх сайтах. Рішення власника - `IDEAS.md`, п. 25. */

export type EmbedTheme = 'auto' | 'light' | 'dark'

export interface EmbedOptions {
  theme: EmbedTheme
  /** Без обкладинки й опису (для вузьких місць). */
  compact: boolean
  /** Висота iframe, px (з `embed.js` підлаштовується сама). */
  height: number
  /** Додати `embed.js`, що підганяє висоту iframe під вміст. */
  autoHeight: boolean
}

/** Особливий «код» універсального віджета «Де я учасник»: показує список того, хто зараз залогінений. */
export const EMBED_ME = 'me'

export const DEFAULT_EMBED: EmbedOptions = { theme: 'auto', compact: false, height: 420, autoHeight: true }

export const EMBED_MESSAGE = 'zbyraika:height'

/** Адреса віджета. Параметри за замовчуванням не пишемо, щоб посилання лишалось коротким. */
export function embedUrl(origin: string, target: string, options: Partial<EmbedOptions> = {}): string {
  const { theme, compact } = { ...DEFAULT_EMBED, ...options }
  const params = new URLSearchParams()
  if (theme !== 'auto') params.set('theme', theme)
  if (compact && target !== EMBED_ME) params.set('compact', '1')
  const query = params.toString()
  return `${origin}/embed/${target}${query ? `?${query}` : ''}`
}

const escapeAttr = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** Готовий HTML для вставки на сайт. */
export function embedSnippet(origin: string, target: string, title: string, options: Partial<EmbedOptions> = {}): string {
  const opts = { ...DEFAULT_EMBED, ...options }
  const height = Math.max(120, Math.round(opts.height))
  const frame = `<iframe src="${escapeAttr(embedUrl(origin, target, opts))}" title="${escapeAttr(title)}" style="width:100%;height:${height}px;border:0" loading="lazy"></iframe>`
  return opts.autoHeight ? `${frame}\n<script async src="${origin}/embed.js"></script>` : frame
}

/** Параметри з адреси віджета; невідомі значення ігноруються. */
export function parseEmbedParams(search: string): { theme: EmbedTheme; compact: boolean } {
  const params = new URLSearchParams(search)
  const theme = params.get('theme')
  return {
    theme: theme === 'light' || theme === 'dark' ? theme : 'auto',
    compact: params.get('compact') === '1',
  }
}
