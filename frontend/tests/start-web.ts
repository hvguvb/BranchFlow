import { createServer } from 'vite'

// Own the server directly so teardown also releases the port on Windows.
export default async function startWeb() {
  const server = await createServer({ mode: 'e2e', server: { port: 5187 } })
  await server.listen()
  return () => server.close()
}
