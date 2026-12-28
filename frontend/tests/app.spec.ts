import { test, expect, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'

let api: ChildProcess
let password: string

test.beforeAll(async () => {
  api = spawn(process.execPath, ['--import', 'tsx', 'local/demo.ts'], {
    cwd: resolve('../backend'), env: { ...process.env, DEMO_PORT: '4189' },
    stdio: ['pipe','pipe','inherit'], windowsHide: true,
  })
  password = await new Promise<string>((accept, reject) => {
    let log = ''
    api.stdout!.on('data', chunk => {
      log += chunk
      const match = log.match(/Temporary demo password: (\S+)\s/)
      if (match) accept(match[1])
    })
    api.once('error', reject)
    api.once('exit', () => reject(new Error('Demo API stopped')))
  })
})

test.afterAll(async () => {
  if (api && api.exitCode === null && api.signalCode === null) {
    const closed = once(api, 'close')
    api.stdin!.end('stop\n')
    await closed
  }
})

async function login(page: Page, account: string) {
  await page.goto('/')
  await page.locator('#email').fill(account + '@example.com')
  await page.locator('#password').fill(password)
  await page.locator('button[type=submit]').click()
  await expect(page.locator('nav')).toBeVisible()
}

test('sign-in, failed credentials, help, RTL, theme and mobile layout', async ({ page }, info) => {
  await page.goto('/')
  await expect(page.getByText('System online')).toBeVisible()
  await page.screenshot({ path: info.outputPath('login.png') })
  await page.getByText('Forgot password?').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('#email').fill('ops@example.com')
  await page.locator('#password').fill('wrong-password')
  await page.getByRole('button', { name: 'Show password' }).click()
  await expect(page.locator('#password')).toHaveAttribute('type','text')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert')).toContainText('Check your email')
  await page.setViewportSize({ width: 375, height: 800 })
  await page.getByRole('button', { name: 'Dark mode' }).click()
  await page.getByText('العربية').click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark')
  await expect(page.getByText('أهلاً بعودتك')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await page.screenshot({ path: info.outputPath('arabic.png') })
})

test('operations sees real KPIs, filters and exports, restores and revokes a session', async ({ page }, info) => {
  await login(page, 'ops')
  await page.getByLabel('Month').fill('2026-01')
  await expect(page.locator('.metrics')).toContainText('1,000')
  await expect(page.locator('.metrics')).toContainText('600')
  await expect(page.locator('.ranking')).toContainText('USB-C cable')
  await page.screenshot({ path: info.outputPath('overview.png') })
  const branch = page.getByRole('combobox', { name: 'Branch', exact: true })
  await branch.selectOption({ label: 'Damascus' })
  await expect(page.locator('.metrics .metric').first()).toHaveText('0 SYP')
  await branch.selectOption({ label: 'Aleppo' })
  await expect(page.locator('.metrics .metric').first()).toHaveText('1,000 SYP')
  await page.getByText('Reports', { exact: true }).click()
  await expect(page.locator('tbody')).toContainText('1,000')
  for (const format of ['CSV','PDF']) {
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download ' + format }).click()
    expect((await download).suggestedFilename()).toMatch(new RegExp(format.toLowerCase() + '$'))
  }
  await page.getByRole('combobox', { name: 'Report type' }).selectOption('low-stock')
  await expect(page.locator('tbody')).toContainText('CAB-01')
  await expect(page.locator('input[type=month]')).toHaveCount(0)
  expect(await page.evaluate(() => Object.keys(localStorage).filter(k => !['language','theme'].includes(k)))).toEqual([])
  await page.reload()
  await expect(page.getByText('Gross profit')).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.locator('#email')).toBeVisible()
  await page.reload()
  await expect(page.locator('#email')).toBeVisible()
})

test('branch manager has no profit or branch selector and can refresh an expired token', async ({ page }) => {
  await login(page, 'manager')
  await expect(page.getByText('Net sales', { exact: true })).toBeVisible()
  await expect(page.getByText('Gross profit')).toHaveCount(0)
  await expect(page.locator('select')).toHaveCount(0)
  await page.route('**/api/reports/sales?*', route => route.fulfill({ status: 401 }), { times: 1 })
  const renewed = page.waitForResponse('**/api/auth/refresh')
  await page.getByText('Reports', { exact: true }).click()
  expect((await renewed).status()).toBe(200)
  await expect(page.locator('main h2')).toContainText('Sales over time')
  await page.getByText('العربية').click()
  await expect(page.locator('main h2')).toContainText('المبيعات')
  await page.context().clearCookies()
  await page.route('**/api/dashboard?*', route => route.fulfill({ status: 401 }))
  await page.getByRole('button', { name: 'نظرة عامة' }).click()
  await expect(page.locator('#email')).toBeVisible()
  await expect(page.locator('.workspace')).toHaveCount(0)
})

for (const [account, title, content] of [
  ['warehouse','Inventory','Aleppo warehouse'],
  ['damascus','Inventory','Damascus warehouse'],
  ['sales','Available products','CAB-01'],
  ['accountant','Approved returns','No records'],
]) {
  test(account + ' only sees assigned work', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await login(page, account)
    await expect(page.locator('h1')).toHaveText(title)
    await expect(page.locator('main')).toContainText(content)
    await expect(page.getByText('Reports', { exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  })
}
