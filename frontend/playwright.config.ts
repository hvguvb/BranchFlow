import { defineConfig } from '@playwright/test'

export default defineConfig({
  workers: 1,
  timeout: 90000,
  expect: { timeout: 20000 },
  use: { baseURL: 'http://127.0.0.1:5187', actionTimeout: 15000, viewport: { width: 1366, height: 850 } },
  globalSetup: './tests/start-web.ts',
})
