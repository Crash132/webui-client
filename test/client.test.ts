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

/** Where the server sends requests on to, if anywhere. */
let redirect: ((url: URL) => string | undefined) | null = null

const respond = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  sent = []
  instant = { '/api/config': CONFIG }
  redirect = null
  fake.windows.length = 0
  fake.cookie = ''
  fake.fetch = (url, init) => new Promise((resolve, reject) => {
    const token = new Headers(init.headers).get('authorization')?.replace('Bearer ', '')
    sent.push({ url, token, answer: (body, status) => resolve(respond(body, status)), fail: (message) => reject(new Error(message)) })
    init.signal?.addEventListener('abort', () => reject(init.signal!.reason))
    const { pathname } = new URL(url)
    const location = redirect?.(new URL(url))
    if (location !== undefined) resolve(new Response(null, { status: 308, headers: { location } }))
    else if (pathname in instant) resolve(respond(instant[pathname]))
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

test('a sign-in is renewed when it runs out', async () => {
  const { client, store, happened } = signedIn(session('old', 1))
  const requests = [client.request('GET', '/api/models'), client.request('GET', '/api/models')]
  ;(await waitingFor(REFRESH)).answer(NEW)
  await until('the requests', () => sent.length === 3)
  for (const s of sent.slice(1)) { assert.equal(s.token, 'late'); s.answer({ data: [] }) }
  assert.deepEqual(await Promise.all(requests), [{ data: [] }, { data: [] }])
  assert.equal(store.auth?.token, 'late')
  assert.deepEqual(happened, ['reconnected'])
})

test('a renewal that arrives after signing out changes nothing', async () => {
  const { client, store, happened } = signedIn(session('old', 1))
  const request = client.request('GET', '/api/models')
  const refused = assert.rejects(request, /signed out/)
  const renewal = await waitingFor(REFRESH)
  const out = client.signOut()
  renewal.answer(NEW)
  await refused
  ;(await waitingFor('/signout')).answer({})
  await out
  assert.equal(store.auth, null)
  assert.deepEqual(happened, [])
  assert.ok(!sent.some((s) => s.token === 'late'))
})

test('a refused renewal of an earlier sign-in leaves the new one alone', async () => {
  const { client, store, happened } = signedIn(session('old', 1))
  const refused = assert.rejects(client.request('GET', '/api/models'))
  const renewal = await waitingFor(REFRESH)
  void client.signOut()
  instant['/api/v1/auths/'] = { id: 'me', name: 'Me', email: '', role: 'user' }
  assert.equal((await client.signIn({ method: 'apikey', key: 'sk-new' })).status, 'ok')
  renewal.answer({ detail: 'no' }, 401)
  await refused
  assert.equal(store.auth?.token, 'sk-new')
  assert.equal(client.user?.name, 'Me')
  assert.deepEqual(happened, [])
})

test("one server never gets another's token", async () => {
  const { client, store, happened } = signedIn(session('old', 1))
  const refused = assert.rejects(client.request('GET', '/api/models'))
  const renewal = await waitingFor(REFRESH)
  assert.equal((await client.connect(B)).status, 'ok')
  // The new server's sign-in runs out too, and must not wait for the old one's renewal.
  store.auth = session('b', 1)
  const request = client.request('GET', '/api/v1/chats/')
  await until('its own renewal', () => sent.some((s) => s.url === `${B}/api/v1/auths/sessions/refresh`))
  renewal.answer(NEW)
  await refused
  assert.equal(store.auth?.token, 'b')
  assert.deepEqual(happened, [])
  sent.findLast((s) => s.url.endsWith(REFRESH))!.answer({ ...NEW, token: 'b2' })
  ;(await waitingFor('/chats/')).answer([])
  await request
  assert.equal(store.auth?.token, 'b2')
  for (const s of sent.filter((s) => s.token)) assert.equal(s.url.startsWith(B), s.token!.startsWith('b'), `${s.token} went to ${s.url}`)
})

test('signing out while a request is being checked', async () => {
  for (const auth of [session('old'), { kind: 'token', token: 'old' } as const]) {
    sent = []
    const { client, store, happened } = signedIn(auth)
    const refused = assert.rejects(client.request('GET', '/api/models'), /signed out/)
    ;(await waitingFor('/api/models')).answer({ detail: '401' }, 401)
    const check = await waitingFor('/auths/')
    void client.signOut()
    check.answer({ detail: '401' }, 401)
    await refused
    assert.equal(store.auth, null)
    assert.deepEqual(happened, [], auth.kind)
  }
})

test('a sign-in that is answered after changing servers is dropped', async () => {
  for (const [body, status] of [[{ token: 'a-token' }, 200], [{ detail: 'Wrong password' }, 400]] as const) {
    sent = []
    const { client, store } = signedIn(null)
    const signIn = client.signIn({ method: 'password', email: 'me', password: 'x' })
    const reply = await waitingFor('/signin')
    await client.connect(B)
    store.auth = { kind: 'token', token: 'b' }
    reply.answer(body, status)
    assert.equal((await signIn).status, 'error')
    assert.equal(store.auth.token, 'b')
    assert.ok(!sent.some((s) => s.token === 'a-token'))
  }
})

test('a saved sign-in that has expired says so', async () => {
  const { client, store, happened } = signedIn({ kind: 'token', token: 'old' })
  fake.fetch = async (url) => (url.endsWith('/api/config') ? respond(CONFIG) : respond({ detail: '401' }, 401))
  await client.resume()
  assert.match(client.problem ?? '', /has expired/)
  assert.equal(store.auth, null)
  assert.deepEqual(happened, ['signed out'])
  const signIn = await client.signIn({ method: 'password', email: 'me', password: 'x' })
  assert.notEqual(signIn.status === 'error' && signIn.message, 'Sign-in was cancelled.')
})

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

test('the server reads documents, but not pictures', async () => {
  const { client } = signedIn(session('secret'))
  instant['/api/v1/files/'] = { id: 'f1' }
  await client.upload('a.txt', 'text/plain', new ArrayBuffer(1), true)
  await client.upload('a.png', 'image/png', new ArrayBuffer(1), false)
  assert.deepEqual(sent.map((s) => s.url), [`${A}/api/v1/files/`, `${A}/api/v1/files/?process=false`])
})

// ------------------------------------------------------------------ redirects

test('nothing is sent along when the server redirects elsewhere', async () => {
  // Another host, another port, and the same host without encryption.
  for (const elsewhere of [B, `${A}:8443`, 'http://a.example', '//b.example']) {
    redirect = ({ origin, pathname }) => (origin === A ? elsewhere + pathname : undefined)
    const { client, store, happened } = signedIn(session('secret'))
    const refused = /The server redirects to https?:\/\//
    await assert.rejects(client.request('GET', '/api/v1/chats/'), refused)
    await assert.rejects(client.request('POST', '/api/v1/chats/new', { private: true }), refused)
    await assert.rejects(client.upload('a.txt', 'text/plain', new ArrayBuffer(1), true), refused)
    await assert.rejects(client.chat('1', { private: true }, () => {}), refused)
    await assert.rejects(client.artifactFile('/x', {}))
    assert.equal(store.auth?.token, 'secret', 'that says nothing about the sign-in')
    assert.deepEqual(happened, [])
    const signIn = await client.signIn({ method: 'password', email: 'me', password: 'x' })
    assert.match(signIn.status === 'error' ? signIn.message : '', refused)
  }
  assert.ok(sent.length > 0 && sent.every((s) => new URL(s.url).origin === A))
})

test('the live connection is not sent elsewhere either', async () => {
  redirect = ({ origin, pathname }) => (origin === A ? B + pathname : undefined)
  const { client } = signedIn(session('secret'))
  client.live.start(A)
  await until('a request', () => sent.length > 0)
  await new Promise((resolve) => { setTimeout(resolve, 50) })
  client.live.stop()
  assert.ok(sent.every((s) => new URL(s.url).origin === A))
})

test('redirects within the server are followed', async () => {
  redirect = ({ pathname }) => (pathname === '/api/old' ? '/api/new' : undefined)
  instant['/api/new'] = { fine: true }
  assert.deepEqual(await signedIn(session('secret')).client.request('GET', '/api/old'), { fine: true })
  assert.deepEqual(sent.map((s) => [s.url, s.token]), [[`${A}/api/old`, 'secret'], [`${A}/api/new`, 'secret']])
})

test('a server that moves HTTP to HTTPS is used and saved with HTTPS', async () => {
  for (const [typed, lands, url] of [
    ['http://a.example', `${A}/api/config`, A],
    ['http://a.example:3000', `${A}:3443/api/config/?x=1`, `${A}:3443`],
    ['http://a.example', `${A}/sub/api/config`, `${A}/sub`]
  ] as const) {
    redirect = ({ protocol }) => (protocol === 'http:' ? lands : undefined)
    instant = { '/api/config': CONFIG, '/api/config/': CONFIG, '/sub/api/config': CONFIG }
    const { client, store } = signedIn(null, '')
    const result = await client.connect(typed)
    assert.equal(result.status === 'ok' && result.server.url, url)
    assert.equal(store.serverUrl, url)
  }
})

test('a server that moves to another path is used and saved with that path', async () => {
  const moved = ({ pathname }: URL): string | undefined => (pathname.startsWith('/sub/') ? undefined : `/sub${pathname}`)
  for (const [typed, from, url] of [
    [A, moved, `${A}/sub`],
    // More than one step, and along with the move to HTTPS.
    [A, ({ pathname }: URL) => ({ '/api/config': '/old/api/config', '/old/api/config': '/sub/api/config' })[pathname], `${A}/sub`],
    ['http://a.example', (at: URL) => (at.protocol === 'http:' ? A + at.pathname : moved(at)), `${A}/sub`],
    // Neither of these says that the server is anywhere else.
    [A, ({ pathname }: URL) => (pathname === '/api/config' ? '/api/config/' : undefined), A],
    [A, ({ pathname }: URL) => (pathname === '/api/config' ? '/config.json' : undefined), A]
  ] as const) {
    redirect = from
    instant = { '/sub/api/config': CONFIG, '/api/config/': CONFIG, '/config.json': CONFIG }
    const { client, store } = signedIn(null, '')
    const result = await client.connect(typed)
    assert.equal(result.status === 'ok' && result.server.url, url)
    assert.equal(store.serverUrl, url)
  }
})

test('a saved address that leads to another path is put right, and the sign-in stays', async () => {
  redirect = ({ pathname }) => (pathname.startsWith('/sub/') ? undefined : `/sub${pathname}`)
  instant = { '/sub/api/config': CONFIG, '/sub/api/v1/auths/': { id: '1', name: 'Me', role: 'user' } }
  const { client, store } = signedIn(session('mine'))
  await client.resume()
  assert.equal(store.serverUrl, `${A}/sub`)
  assert.equal(store.auth?.token, 'mine')
  assert.equal(client.user?.name, 'Me')
  assert.ok(sent.every((s) => !s.token || s.url.startsWith(`${A}/sub/`)))

  // Typing another address is still a change of server.
  redirect = null
  instant['/api/config'] = CONFIG
  await client.connect(A)
  assert.deepEqual([store.serverUrl, store.auth], [A, null])
})

test('any other move is left to the person to decide', async () => {
  for (const [typed, lands, message] of [
    [A, `${B}/api/config`, /redirects to https:\/\/b\.example\./],
    ['http://a.example', `${B}/api/config`, /redirects to https:\/\/b\.example\./],
    ['http://a.example', `${A}/login`, /redirects to https:\/\/a\.example\./],
    [A, 'http://a.example/api/config', /redirects to an unencrypted one/]
  ] as const) {
    sent = []
    redirect = ({ origin }) => (origin === typed ? lands : undefined)
    const { client, store } = signedIn(null, '')
    const result = await client.connect(typed)
    assert.match(result.status === 'error' ? result.message : '', message)
    assert.equal(store.serverUrl, '')
    assert.deepEqual(sent.map((s) => s.url), [`${typed}/api/config`])
  }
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
