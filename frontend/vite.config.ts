import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ mode }) => {
  const port = mode === 'demo' ? 4001 : mode === 'e2e' ? 4189 : 4000
  const target = 'http://127.0.0.1:' + port
  const server = {
    ...(mode === 'demo' && { port: 5175 }),
    host: '127.0.0.1', strictPort: true,
    proxy: { '/api': target, '/health': target },
  }
  return { plugins: [react(), tailwindcss()], server, preview: server }
})
