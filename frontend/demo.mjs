import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

// Give the disposable API its own free port, even when the regular app is open.
const api = spawn(process.execPath, ['--import', 'tsx', 'local/demo.ts'], {
  cwd: new URL('../backend/', import.meta.url), windowsHide: true,
  env: { ...process.env, DEMO_PORT: '0', DEMO_DATA: 'showcase' },
  stdio: ['pipe', 'pipe', 'inherit'],
})
let web
let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  if (api.stdin.writable) api.stdin.end('stop\n')
  await web?.close()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
api.once('exit', code => {
  if (!stopping) process.exitCode = code || 1
  void stop()
})
try {
  console.log('Preparing sample sales and returns...')
  const target = await new Promise((resolve, reject) => {
    let output = ''
    api.stdout.on('data', chunk => {
      output += chunk
      const match = output.match(/Local demo at (http:\/\/127\.0\.0\.1:\d+)\r?\n/)
      if (match) resolve(match[1])
    })
    api.once('error', reject)
    api.once('exit', () => reject(new Error('Demo API stopped before it was ready')))
  })
  web = await createServer({
    root: fileURLToPath(new URL('.', import.meta.url)), mode: 'demo',
    server: { strictPort: false, proxy: { '/api': target, '/health': target } },
  })
  if (!stopping) {
    await web.listen()
    web.printUrls()
    console.log('Choose a demo role. Stop with Ctrl+C to discard the sample data.')
  } else await web.close()
} catch (error) {
  if (!stopping) {
    console.error(error)
    process.exitCode = 1
  }
  await stop()
}
