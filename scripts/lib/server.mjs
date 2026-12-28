import { createServer } from 'node:http'

const KEY = 'sk-test-key'
const ANSWERS = {
  '/api/config': { name: 'Test server', version: '0.9.0', features: { auth: true } },
  '/api/v1/auths/': { id: '1', name: 'Test User', email: 'test@example.com', role: 'user' },
  '/api/models': { data: [{ id: 'test', name: 'Test model' }] }
}

/** Just enough of an Open WebUI server to sign in to, for as long as this script runs. */
export async function startServer() {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost')
    const allowed = pathname === '/api/config' || request.headers.authorization === `Bearer ${KEY}`
    response.writeHead(allowed ? 200 : 401, { 'content-type': 'application/json' })
    response.end(JSON.stringify(allowed ? ANSWERS[pathname] ?? [] : { detail: 'Not signed in' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    async signIn(app) {
      const connected = await app.evaluate(`window.app.connect('${url}')`)
      const result = await app.evaluate(`window.app.signIn({ method: 'apikey', key: '${KEY}' })`)
      if (result?.status !== 'ok') throw new Error(`Signing in failed: ${JSON.stringify([connected, result])}`)
    }
  }
}

/** Part of the first screen when a saved sign-in still works. */
export const SIGNED_IN = 'Test User'
