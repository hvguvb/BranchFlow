import { test, expect, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { createServer, type ViteDevServer } from 'vite'

export function useShowcase() {
  const api = useDemo('showcase')
  let demo: ViteDevServer
  test.beforeAll(async () => {
    const target = 'http://127.0.0.1:4189'
    demo = await createServer({ mode: 'demo', server: {
      port: 5188, proxy: { '/api': target, '/health': target },
    } })
    await demo.listen()
  })
  test.afterAll(async () => { await demo?.close() })
  return api
}

export function useDemo(data: 'minimal' | 'showcase' = 'minimal') {
  let api: ChildProcess
  let password: string

  test.beforeAll(async () => {
    api = spawn(process.execPath, ['--import', 'tsx', 'local/demo.ts'], {
      cwd: resolve('../backend'), env: { ...process.env, DEMO_PORT: '4189', DEMO_DATA: data },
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
  return { login, get password() { return password } }
}
