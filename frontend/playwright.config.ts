import { defineConfig } from '@playwright/test'

export default defineConfig({
  workers: 1,
  timeout: 90000,
  expect: { timeout: 20000 },
  use: {
    baseURL: 'http://127.0.0.1:5187', actionTimeout: 15000, viewport: { width: 1366, height: 850 },
    // The test app, demo API, and fonts are all local. Refuse external browser connections.
    proxy: { server: 'http://127.0.0.1:1', bypass: '127.0.0.1,localhost' },
  },
  globalSetup: './tests/start-web.ts',
})
