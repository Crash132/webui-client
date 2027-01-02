import { createServer } from 'node:http'
import { ARTIFACTS, chats, page } from './artifacts.mjs'

const KEY = 'sk-test-key'
const VIEW = '/api/v1/artifacts/view/'
const ANSWERS = {
  '/api/config': { name: 'Test server', version: '0.9.0', features: { auth: true } },
  '/api/v1/auths/': { id: '1', name: 'Test User', email: 'test@example.com', role: 'user' },
  '/api/models': { data: [{ id: 'test', name: 'Test model' }] }
}

/**
 * Just enough of an Open WebUI server to sign in to, for as long as this script runs. With `artifacts` it is one of
 * version 0.14.3 that has a few of them, and `calls` lists what was asked of it. Its model answers every message with
 * `reply`, and then the chat can be opened.
 */
export async function startServer({ artifacts = false, reply = 'Hello.', trap = 'http://127.0.0.1:9' } = {}) {
  const calls = []
  const answers = artifacts ? { ...ANSWERS, '/api/config': { name: 'Test server', version: '0.14.3', features: { auth: true, enable_artifacts: true } }, ...chats() } : ANSWERS
  const saved = new Map(ARTIFACTS.map(({ id }) => [id, {}]))

  const answer = (method, { pathname, searchParams }, body) => {
    if (method === 'POST' && /^\/api\/v1\/chats\/[\w-]+$/.test(pathname)) {
      const id = pathname.endsWith('/new') ? `new-${calls.length}` : pathname.split('/').pop()
      calls.push({ id, chat: body.chat })
      const { chat: _, ...listed } = answers[`/api/v1/chats/${id}`] = { id, title: body.chat.title ?? 'New Chat', created_at: 1_798_000_000, updated_at: 1_798_000_000, chat: { ...answers[`/api/v1/chats/${id}`]?.chat, ...body.chat } }
      answers['/api/v1/chats/'] = [listed, ...(answers['/api/v1/chats/'] ?? []).filter((chat) => chat.id !== id)]
      return answers[`/api/v1/chats/${id}`]
    }
    if (!artifacts || !pathname.startsWith('/api/v1/artifacts/')) return answers[pathname] ?? []
    const [id, action, more] = pathname.slice('/api/v1/artifacts/'.length).split('/')
    if (id === 'search') {
      const items = ARTIFACTS.filter(({ title }) => title.toLowerCase().includes(searchParams.get('query').toLowerCase()))
      return { items, total: items.length }
    }
    const artifact = ARTIFACTS.find((a) => a.id === id)
    if (!artifact) return null
    if (method === 'POST') calls.push({ id, action, body })
    if (action === 'view') return { path: `${VIEW}secret-${id}/`, closed: artifact.tools.length > 0, tools: artifact.tools, state: saved.get(id) }
    if (action === 'state' && more === 'update') return !!Object.assign(saved.get(id), body.changes)
    if (action === 'state') return saved.get(id)
    if (action === 'call') return { result: { answered: body.name } }
    return artifact
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    const send = (status, body, headers = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers })
      response.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    // The address is the sign-in, as on the real server. Nothing else of ours may come along.
    const shown = artifacts && ARTIFACTS.find(({ id }) => url.pathname.startsWith(`${VIEW}secret-${id}/`))
    if (shown) {
      if (request.headers.authorization || request.headers.cookie) calls.push({ leaked: request.url })
      const { html, policy } = page(shown, `http://127.0.0.1:${server.address().port}${VIEW}`, trap)
      return send(200, html, { 'content-type': 'text/html', 'content-security-policy': policy, 'cache-control': 'no-store' })
    }
    if (url.pathname !== '/api/config' && request.headers.authorization !== `Bearer ${KEY}`) return send(401, { detail: 'Not signed in' })
    let body = ''
    for await (const part of request) body += part
    if (url.pathname === '/api/chat/completions') {
      const asked = JSON.parse(body)
      calls.push({ asked })
      if (!asked.stream) return send(200, { choices: [{ message: { content: 'A title' } }] })
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const word of reply.split(/(?<= )/)) response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: word } }] })}\n\n`)
      return response.end('data: [DONE]\n\n')
    }
    const found = answer(request.method, url, body && JSON.parse(body))
    if (found === null) send(404, { detail: "We could not find what you're looking for :/" })
    else send(200, found)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  return {
    url, calls, saved, close: () => server.close(),
    async signIn(app) {
      const connected = await app.evaluate(`window.app.connect('${url}')`)
      const result = await app.evaluate(`window.app.signIn({ method: 'apikey', key: '${KEY}' })`)
      if (result?.status !== 'ok') throw new Error(`Signing in failed: ${JSON.stringify([connected, result])}`)
    }
  }
}

/** Part of the first screen when a saved sign-in still works. */
export const SIGNED_IN = 'Test User'
