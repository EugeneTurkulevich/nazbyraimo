// Збирає функції в один файл dist/index.js. Код з @zbyraika/shared і zod вбудовується,
// тому на сервері достатньо firebase-admin та firebase-functions із package.json.
import { build } from 'esbuild'

const watch = process.argv.includes('--watch')

const options = {
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  logLevel: 'info',
  external: ['firebase-admin', 'firebase-admin/*', 'firebase-functions', 'firebase-functions/*'],
}

if (watch) {
  const { context } = await import('esbuild')
  const ctx = await context(options)
  await ctx.watch()
} else {
  await build(options)
}
