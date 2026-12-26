import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Усі файли діляться однією базою емулятора, тож запускаємо їх послідовно.
    fileParallelism: false,
    // Admin SDK у сервісних тестах працює з окремим проєктом емулятора, щоб не
    // перетинатися з rules.test.ts (emulators:exec виставляє FIREBASE_CONFIG для demo-zbyraika).
    env: {
      GCLOUD_PROJECT: 'demo-zbyraika-svc',
      FIREBASE_CONFIG: JSON.stringify({ projectId: 'demo-zbyraika-svc' }),
    },
  },
})
