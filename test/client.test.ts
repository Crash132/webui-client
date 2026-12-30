import assert from 'node:assert/strict'
import { after, beforeEach, test as run } from 'node:test'
import type { Client as ClientType } from '../src/main/client.ts'
import type { Auth } from '../src/main/store.ts'
import type * as Electron from './lib/electron.ts'
import { loader } from './lib/load.ts'
import { until } from './lib/server.ts'

/** Something that never comes fails only the test that waits for it. */
const test = (name: string, body: () => Promise<void>): void => void run(name, { timeout: 8000 }, body)
const alive = setInterval(() => {}, 1000)

const { load, close } = await loader()
after(() => { clearInterval(alive); return close() })
const { Client } = await load<typeof import('../src/main/client.ts')>('src/main/client.ts')
const { fake } = await load<typeof Electron>('test/lib/electron.ts')

const A = 'https://a.example'
const B = 'https://b.example'
const CONFIG = { name: 'Test', version: '0.13.0', features: { auth: true } }

interface Sent { url: string; token?: string; answer: (body: unknown, status?: number) => void; fail: (message: string) => void }
let sent: Sent[] = []
/** What the server says at once. Anything else waits until the test answers it. */
let instant: Record<string, unknown> = {}

const respond = (url: string, body: unknown, status = 200): Response =>
  Object.defineProperty(new Response(JSON.stringify(body), { status }), 'url', { value: url })

beforeEach(() => {
  sent = []
  instant = { '/api/config': CONFIG }
  fake.windows.length = 0
  fake.cookie = ''
  fake.fetch = (url, init) => new Promise((resolve, reject) => {
    const token = new Headers(init.headers).get('authorization')?.replace('Bearer ', '')
    sent.push({ url, token, answer: (body, status) => resolve(respond(url, body, status)), fail: (message) => reject(new Error(message)) })
    init.signal?.addEventListener('abort', () => reject(init.signal!.reason))
    const { pathname } = new URL(url)
    if (pathname in instant) resolve(respond(url, instant[pathname]))
  })
})

const session = (token: string, expiresIn = 3600): Auth =>
  ({ kind: 'session', token, refreshToken: `${token}-refresh`, expiresAt: Date.now() / 1000 + expiresIn })

/** The app, signed in to a server. */
function signedIn(auth: Auth | null, url = A) {
  const store = {
    serverUrl: url, auth,
    getAuth() { return this.auth },
    setAuth(value: Auth | null) { this.auth = value },
    trustedCertificate: () => undefined
  }
  const client: ClientType = new Client(store as never)
  client.server = { url, config: CONFIG }
  const happened: string[] = []
  client.onSignedOut = () => happened.push('signed out')
  client.live.renew = () => { happened.push('reconnected') }
  return { client, store, happened }
}

const waitingFor = async (path: string): Promise<Sent> => {
  await until(path, () => sent.some((s) => s.url.endsWith(path)))
  return sent.findLast((s) => s.url.endsWith(path))!
}
const REFRESH = '/auths/sessions/refresh'
const NEW = { token: 'late', refresh_token: 'late-refresh', expires_at: Date.now() / 1000 + 3600 }

// ------------------------------------------------------------------ addresses

const connectable = () => signedIn(null, '').client

test('an address typed without a scheme uses HTTPS where it can', async () => {
  const result = await connectable().connect('192.168.1.20:3000')
  assert.equal(result.status === 'ok' && result.server.url, 'https://192.168.1.20:3000')
  assert.ok(!sent.some((s) => s.url.startsWith('http:')), 'HTTP is not even tried')
})

test('a server without HTTPS connects just as well', async () => {
  instant = {}
  for (const quick of [true, false]) {
    sent = []
    const started = Date.now()
    const connecting = connectable().connect('nas')
    // Either the port says no at once, or a firewall swallows the request and nothing ever comes back.
    if (quick) (await waitingFor('/api/config')).fail('net::ERR_SSL_PROTOCOL_ERROR')
    await until('HTTP', () => sent.some((s) => s.url === 'http://nas/api/config'))
    sent.at(-1)!.answer(CONFIG)
    const result = await connecting
    assert.equal(result.status === 'ok' && result.server.url, 'http://nas')
    // Waiting for HTTPS to give up by itself would take 12 seconds.
    assert.ok(Date.now() - started < (quick ? 1500 : 4000), `took ${Date.now() - started} ms`)
  }
})

test('slow HTTPS still counts when HTTP does not work', async () => {
  instant = {}
  const connecting = connectable().connect('nas')
  const secure = await waitingFor('/api/config')
  await until('HTTP', () => sent.length === 2)
  sent[1]!.fail('net::ERR_CONNECTION_REFUSED')
  secure.answer(CONFIG)
  const result = await connecting
  assert.equal(result.status === 'ok' && result.server.url, 'https://nas')
})

test('when nothing works, the more telling problem is shown', async () => {
  instant = {}
  const connecting = connectable().connect('nas')
  ;(await waitingFor('/api/config')).fail('net::ERR_SSL_PROTOCOL_ERROR')
  await until('HTTP', () => sent.length === 2)
  sent[1]!.answer('<html>')
  const result = await connecting
  assert.match(result.status === 'error' ? result.message : '', /isn't an Open WebUI server/)
})

test('a server that was saved with HTTP stays as it is', async () => {
  const { client, store } = signedIn({ kind: 'apikey', token: 'sk' }, 'http://192.168.1.20:3000')
  instant['/api/v1/auths/'] = { id: 'me', name: 'Me', email: '', role: 'user' }
  await client.resume()
  assert.equal(client.user?.name, 'Me')
  assert.equal(store.auth?.token, 'sk')
  assert.ok(sent.every((s) => s.url.startsWith('http://192.168.1.20:3000/')))
})

// ------------------------------------------------------------- sign-in window

/** Whether a page may go to an address. */
function allows(contents: Electron.FakeContents, url: string, event = 'will-frame-navigate', isMainFrame = true): boolean {
  let stopped = false
  const details = { url, isMainFrame, preventDefault: () => { stopped = true } }
  contents.emit(event, details, url)
  return !stopped
}

test('the sign-in window and its pop-ups only show web pages and get no permissions', async () => {
  const { client, store } = signedIn(null)
  instant['/api/v1/auths/'] = { id: 'me', name: 'Me', email: '', role: 'user' }
  const signIn = client.browserSignIn()
  await until('the window', () => fake.windows.length)
  const { options, webContents } = fake.windows[0]!

  const ses = options.webPreferences.session as Electron.FakeSession
  for (const permission of ['media', 'geolocation', 'notifications', 'openExternal']) {
    let allowed: boolean | undefined
    ses.permissionRequest?.(webContents, permission, (value) => { allowed = value })
    assert.equal(allowed, false, permission)
  }
  assert.equal(ses.permissionCheck?.(), false)

  const popup = (from: Electron.FakeContents) => {
    const child = new (fake.windows[0]!.constructor as typeof Electron.BrowserWindow)()
    from.emit('did-create-window', child, {})
    return child.webContents
  }
  const first = popup(webContents)
  for (const contents of [webContents, first, popup(first)]) {
    for (const event of ['will-frame-navigate', 'will-redirect']) {
      assert.ok(allows(contents, 'https://accounts.google.com/o/oauth2', event))
      assert.ok(allows(contents, 'http://a.example/auth', event))
      for (const url of ['file:///etc/passwd', 'ms-settings:', 'data:text/html,x', 'javascript:1', 'nonsense']) assert.ok(!allows(contents, url, event), `${event} ${url}`)
    }
    assert.ok(allows(contents, 'about:srcdoc', 'will-frame-navigate', false), 'pages use empty frames of their own')
    // Google opens its page straight away; others open an empty window first and send it on.
    for (const url of ['https://accounts.google.com/gsi/select', 'about:blank']) assert.equal(contents.openHandler?.({ url }).action, 'allow', url)
    for (const url of ['file:///etc/passwd', 'ms-settings:', 'data:text/html,x']) assert.equal(contents.openHandler?.({ url }).action, 'deny', url)
    const preferences = contents.openHandler!({ url: 'about:blank' }).overrideBrowserWindowOptions.webPreferences
    assert.deepEqual([preferences.sandbox, preferences.contextIsolation, preferences.nodeIntegration], [true, true, false])
  }

  fake.cookie = 'token-from-page'
  assert.equal((await signIn).status, 'ok')
  assert.equal(store.auth?.token, 'token-from-page')
})
