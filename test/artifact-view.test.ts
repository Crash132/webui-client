import assert from 'node:assert/strict'
import { connect } from 'node:net'
import { after, beforeEach, test } from 'node:test'
import type { Site } from '../src/shared/artifacts.ts'
import type { SiteChoices } from '../src/main/store.ts'
import type * as Electron from './lib/electron.ts'
import { loader } from './lib/load.ts'
import { until } from './lib/server.ts'

const { load, close } = await loader()
after(close)
const { Client } = await load<typeof import('../src/main/client.ts')>('src/main/client.ts')
const { ArtifactView } = await load<typeof import('../src/main/artifact.ts')>('src/main/artifact.ts')
const { fake, BrowserWindow } = await load<typeof Electron>('test/lib/electron.ts')

const SERVER = 'https://ai.example'
const ID = '11111111-1111-4111-8111-111111111111'
const PATH = '/api/v1/artifacts/view/secret/'
const BASE = SERVER + PATH
/** The same, as the page sees it. */
const PAGE = `yavlo-artifact://files${PATH}`
const LOOK = { theme: 'dark' as const, language: 'en', font: '"A" <b>', fontSize: '15px' }

let page: object
let saved: { version_id?: string; data: unknown }
/** What the app asked the server for, and with what. */
let asked: { url: string; init: RequestInit }[]
/** What someone chose before, as the app keeps it. */
let kept: Map<string, SiteChoices>
beforeEach(() => {
  page = { path: PATH, closed: false, tools: [], state: { a: 1 } }
  saved = { version_id: 'v1', data: { files: [1], tools: [] } }
  asked = []
  kept = new Map()
  fake.views.length = 0
  fake.proxy = 'DIRECT'
  fake.fetch = async (url, init) => {
    asked.push({ url, init })
    const answer = url.startsWith(BASE) ? new Response('<h1>File</h1>', { headers: { 'content-type': 'text/html', 'content-security-policy': 'default-src *', link: '<https://cdn.example/a>; rel=preload', 'set-cookie': 'a=1' } })
      : new Response(JSON.stringify(init.method === 'POST' ? page : saved))
    return Object.defineProperty(answer, 'url', { value: url })
  }
})

async function setUp({ addresses = {} as Record<string, string[]> } = {}) {
  const auth = { kind: 'apikey', token: 'our-token' }
  const client = new Client({ serverUrl: SERVER, auth, getAuth: () => auth, setAuth() {}, trustedCertificate: () => undefined } as never)
  client.server = { url: SERVER, config: { name: 'Test', version: '0.14.3', features: {} } } as never
  client.live.watch = () => {}
  const window = new BrowserWindow()
  const store = {
    siteChoices: (artifact: string, version: string) => (kept.get(artifact)?.version === version ? kept.get(artifact)! : { version, allowed: [], blocked: [] }),
    saveSiteChoices: (artifact: string, choices: SiteChoices) => { kept.set(artifact, choices) }
  }
  const lookedUp: string[] = []
  const artifact = new ArtifactView(client, store as never, () => window as never, async (host) => { lookedUp.push(host); return addresses[host] ?? ['93.184.216.34'] })
  const news: any[] = []
  artifact.news = (item) => news.push(item)
  let menuOpen = (_url: string): void => {}
  artifact.onContents = (_contents, open) => { menuOpen = open }
  const opened = await artifact.open('k', ID, LOOK)
  const view = fake.views.at(-1)!
  const contents = view.webContents
  const ses = view.options.webPreferences.session as Electron.FakeSession
  const get = (url: string, init?: RequestInit): Promise<Response> => ses.pages.get('yavlo-artifact')!(new Request(url, init))
  return {
    artifact, window, view, contents, ses, news, opened, menuOpen, get, lookedUp,
    may: (url: string, more: object = {}) => { let ok = false; ses.beforeRequest!({ url, ...more }, ({ cancel }) => { ok = !cancel }); return ok },
    /** The sites it told the window about, once it does. */
    async told() {
      await until('news about sites', () => news.some((item) => item.type === 'sites'))
      return news.splice(0).findLast((item) => item.type === 'sites').sites as Site[]
    },
    /** What the gate says about a connection. */
    async connect(host: string, port = 443) {
      const socket = connect(Number(/:(\d+)$/.exec((ses.proxy as { proxyRules: string }).proxyRules)![1]), '127.0.0.1')
      socket.write(Buffer.from([5, 1, 0, 5, 1, 0, 3, host.length, ...Buffer.from(host), port >> 8, port & 255]))
      const got: Buffer[] = []
      for await (const chunk of socket) got.push(chunk)
      return Buffer.concat(got)[3] === 0 ? 'connected' : 'refused'
    },
    /** Whether the page got to go there. */
    go(url: string, { main = false, inside = false } = {}) {
      let stopped = false
      const frame = { parent: inside ? {} : contents.mainFrame }
      contents.emit('will-frame-navigate', { url, isMainFrame: main, frame, preventDefault: () => { stopped = true } })
      return !stopped
    },
    touch: () => contents.emit('before-mouse-event', {}, { type: 'mouseDown' }),
    download() { let stopped = false; ses.emit('will-download', { preventDefault: () => { stopped = true } }); return !stopped }
  }
}
const withTools = { path: PATH, closed: true, tools: [{ name: 'x', read_only: true }], state: {} }

test('an artifact gets a view of its own that has nothing of the app in it', async () => {
  const { view, window, ses, opened, get } = await setUp()
  const { session, preload, ...rest } = view.options.webPreferences
  assert.deepEqual(rest, {
    sandbox: true, contextIsolation: true, nodeIntegration: false, safeDialogs: true, focusOnNavigation: false, spellcheck: false, allowRunningInsecureContent: true
  })
  assert.match(preload, /artifact\.cjs$/)
  assert.deepEqual(window.contentView.children, [view])
  assert.deepEqual(opened, { tools: [], state: { a: 1 }, sites: [] }, 'the window never hears the address of the page')
  assert.equal(ses.permissionCheck!(), false)
  let allowed = true
  ses.permissionRequest!(null, 'media', (ok) => { allowed = ok })
  assert.equal(allowed, false)

  const host = await get('yavlo-artifact://host/')
  const html = await host.text()
  assert.match(html, /sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"/)
  assert.doesNotMatch(html, /allow-same-origin|our-token|<b>|ai\.example/)
  assert.ok(html.includes(`src="${PAGE}?theme=dark&amp;language=en`))
  assert.match(host.headers.get('content-security-policy')!, /^default-src 'none'.*frame-src yavlo-artifact:\/\/files\/;/)
})

test('an answer with another address than that of an artifact is refused', async () => {
  for (const path of ['/api/v1/auths/', '//evil.example/api/v1/artifacts/view/x/', '/api/v1/artifacts/view/../../auths/', undefined]) {
    page = { path, tools: [] }
    await assert.rejects(setUp(), /makes no sense/, String(path))
  }
  assert.equal(fake.views.length, 0)
})

test('its own files come from this process, without our sign-in or anything the server adds', async () => {
  const { get } = await setUp()
  asked = []
  const file = await get(`${PAGE}js/app.js?v=1`, { headers: { range: 'bytes=0-9', 'x-odd': '1' } })
  assert.equal(await file.text(), '<h1>File</h1>')
  assert.equal(asked[0]!.url, `${BASE}js/app.js?v=1`)
  assert.deepEqual([asked[0]!.init.headers, asked[0]!.init.credentials, asked[0]!.init.redirect], [{ range: 'bytes=0-9' }, 'omit', 'error'])
  assert.deepEqual([...file.headers.keys()], [
    'access-control-allow-origin', 'cache-control', 'connection-allowlist', 'content-type', 'cross-origin-resource-policy', 'referrer-policy', 'x-content-type-options'
  ])
  assert.equal(file.headers.get('connection-allowlist'), '("yavlo-artifact://files")', 'to Chromium, nothing else may be reached')
  asked = []
  for (const [url, init] of [
    ['yavlo-artifact://files/api/config'], [`${PAGE}../other/`], [`${PAGE}..\\..\\..\\..\\config`], [`${PAGE}%2e%2e/%2e%2e/x`], ['yavlo-artifact://else/'], [PAGE, { method: 'POST' }]
  ] as [string, RequestInit?][]) assert.equal((await get(url, init)).status, 403, url)
  assert.deepEqual(asked, [])
})

test('any artifact reaches only its own files, and every other site is listed', async () => {
  for (const tools of [false, true]) {
    if (tools) page = withTools
    const { may, told, ses, get } = await setUp()
    assert.deepEqual([
      `${PAGE}app.js`, 'blob:null/1', 'data:text/css,', 'https://cdn.example/lib.js?secret=1', 'https://cdn.example./other', 'wss://live.example:8443/', 'http://plain.example/', 'https://192.168.1.5/',
      'http://printer/', 'https://ai.example/api/config', 'file:///etc/passwd', 'yavlo-artifact://host/', 'yavlo-artifact://other/'
    ].map((url) => may(url)), [true, true, true, ...Array(10).fill(false)])
    const never = tools ? { never: 'tools' } : {}
    assert.deepEqual(await told(), [
      { name: 'cdn.example', choice: null, ...never }, { name: 'live.example:8443', choice: null, ...never }, { name: 'http://plain.example', choice: null, never: 'plain' },
      { name: '192.168.1.5', choice: null, never: 'network' }, { name: 'http://printer', choice: null, never: 'network' }, { name: 'ai.example', choice: null, never: 'server' }
    ])
    assert.equal(may('yavlo-artifact://host/', { resourceType: 'mainFrame' }), true)
    assert.equal(may(`${PAGE}app.js`, { webContentsId: -1 }), false, 'a request of an earlier page')
    assert.deepEqual(ses.proxy, { mode: 'fixed_servers', proxyRules: (ses.proxy as any).proxyRules, proxyBypassRules: '<-loopback>' })
    assert.equal(ses.spellChecker, false)
    assert.equal(/allow-downloads/.test(await (await get('yavlo-artifact://host/')).text()), !tools)
  }
  // Even when the server forgets to say so.
  page = { ...withTools, closed: undefined }
  const { may, told } = await setUp()
  may('https://cdn.example/')
  assert.equal((await told())[0]!.never, 'tools')
})

test('a page can only ask about so many sites', async () => {
  const { may, told } = await setUp()
  for (let i = 0; i < 500; i++) may(`https://s${i}.example/`)
  assert.equal((await told()).length, 100)
})

test('an allowed site is reached, for this version of the artifact only', async () => {
  const first = await setUp()
  for (const url of ['https://cdn.example/a', 'https://other.example/', 'https://10.0.0.1/']) first.may(url)
  first.artifact.choose('another', ['cdn.example'], 'allowed')
  first.artifact.choose('k', ['cdn.example', '10.0.0.1', 'never-asked.example'], 'allowed')
  first.artifact.choose('k', ['other.example', '10.0.0.1'], 'blocked')
  assert.deepEqual([...kept.values()].map(({ allowed, blocked }) => ({ allowed, blocked })), [{ allowed: ['cdn.example'], blocked: ['other.example', '10.0.0.1'] }])

  const again = await setUp()
  assert.deepEqual(again.opened.sites, [{ name: 'cdn.example', choice: 'allowed' }, { name: 'other.example', choice: 'blocked' }, { name: '10.0.0.1', choice: 'blocked', never: 'network' }])
  assert.deepEqual(['https://cdn.example/b', 'wss://cdn.example/', 'http://cdn.example/', 'https://cdn.example:444/', 'https://a.cdn.example/', 'https://other.example/', 'https://10.0.0.1/'].map((url) => again.may(url)),
    [true, true, false, false, false, false, false])
  const list = '("yavlo-artifact://files" "https://cdn.example" "wss://cdn.example");redirects=allow'
  assert.equal((await again.get(PAGE)).headers.get('connection-allowlist'), list)
  // A page from that site, in a frame, can't loosen it.
  let headers: Record<string, string[]> | undefined
  again.ses.headersReceived!({ url: 'https://cdn.example/frame', responseHeaders: { 'connection-allowlist': ['("*")'], a: ['1'] } }, (answer) => { headers = answer.responseHeaders })
  assert.deepEqual(headers, { a: ['1'], 'Connection-Allowlist': [list] })

  again.artifact.choose('k', ['cdn.example'], null)
  assert.equal(again.may('https://cdn.example/b'), false, 'taken back')
  again.artifact.choose('k', ['cdn.example'], 'allowed')
  for (const changed of [{ version_id: 'v2', data: saved.data }, { version_id: 'v1', data: { files: [2], tools: [] } }]) {
    saved = changed
    assert.deepEqual((await setUp()).opened.sites, [])
  }
})

test('the version that is shown is the one that the choices are for', async () => {
  await setUp()
  assert.deepEqual(JSON.parse(String(asked.find(({ init }) => init.method === 'POST')!.init.body)), { origin: SERVER, version_id: 'v1' })
})

test('the gate looks up only names that were allowed, and never lets one lead to a private address', async () => {
  const { connect, may, artifact, lookedUp, told } = await setUp({ addresses: { 'rebind.example': ['93.184.216.34', '192.168.1.5'], 'mapped.example': ['::ffff:10.0.0.1'] } })
  assert.equal(await connect('secret.example'), 'refused')
  for (const name of ['rebind.example', 'mapped.example', 'fine.example']) {
    may(`https://${name}/`)
    assert.equal(await connect(name), 'refused')
  }
  assert.deepEqual(lookedUp, [], 'looking a name up tells its owner something')
  await told()
  artifact.choose('k', ['rebind.example', 'mapped.example', 'fine.example'], 'allowed')
  assert.equal(await connect('fine.example', 80), 'refused')
  assert.equal(await connect('rebind.example'), 'refused')
  assert.equal(await connect('mapped.example'), 'refused')
  assert.deepEqual(lookedUp, ['rebind.example', 'mapped.example'])
  assert.deepEqual((await told()).map(({ name, choice, never }) => [name, choice, never]), [['rebind.example', null, 'network'], ['mapped.example', null, 'network'], ['fine.example', 'allowed', undefined]])
  assert.deepEqual([...kept.values()][0]!.allowed, ['fine.example'])
  artifact.choose('k', ['rebind.example'], 'allowed')
  assert.equal(may('https://rebind.example/'), false, 'it can never be allowed')
})

test('behind a proxy, where a name leads is unknown, so nothing is reached', async () => {
  fake.proxy = 'PROXY proxy.example:8080; DIRECT'
  const { connect, may, artifact, lookedUp, told } = await setUp()
  may('https://fine.example/')
  artifact.choose('k', ['fine.example'], 'allowed')
  assert.equal(await connect('fine.example'), 'refused')
  assert.deepEqual([lookedUp, (await told())[0]!.never], [[], 'proxy'])
})

test('a link is asked about first, one for each click, and the artifact stays', async () => {
  const { go, touch, contents, news, menuOpen } = await setUp()
  const links = (): string[] => news.splice(0).map((item) => { assert.equal(item.type, 'link'); return item.url })
  assert.equal(go(`${PAGE}?theme=dark`), true)
  assert.equal(go('https://example.com/unasked'), false)
  assert.deepEqual(links(), [], 'nobody clicked')
  touch()
  assert.equal(go('https://example.com/?secret'), false)
  assert.equal(go('https://example.com/b'), false)
  touch()
  assert.deepEqual(contents.openHandler!({ url: 'https://example.com/c' }), { action: 'deny' })
  touch()
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'ms-settings:']) assert.equal(go(url), false)
  assert.equal(go('https://example.com/', { main: true }), false)
  menuOpen('https://example.com/?menu')
  assert.deepEqual(links(), ['https://example.com/?secret', 'https://example.com/c', 'https://example.com/?menu'])
  assert.equal(go('https://video.example/', { inside: true }), true, 'a frame in the artifact is up to the filter for requests')
  assert.equal(go('ms-settings:', { inside: true }), false)
  assert.deepEqual(news, [])
})

test('a script that leaves the page asks like a link after a click, and ends it otherwise', async () => {
  const { contents, touch, news, artifact, told } = await setUp()
  let reloads = 0
  contents.reload = () => { reloads++ }
  const leave = (url: string): void => {
    contents.emit('did-start-navigation', { url, isSameDocument: false, frame: { parent: contents.mainFrame } })
    contents.emit('did-fail-load', {}, -33, '', url, false)
  }
  contents.emit('did-start-navigation', { url: `${PAGE}two.html`, isSameDocument: false, frame: { parent: contents.mainFrame } })
  contents.emit('did-start-navigation', { url: 'https://video.example/', isSameDocument: false, frame: { parent: {} } })
  assert.deepEqual((await told()).map((site) => site.name), ['video.example'], 'a frame in it is something it loads')
  assert.equal(reloads, 0)
  touch()
  leave('https://example.com/?a')
  assert.deepEqual([news.splice(0), reloads], [[{ key: 'k', type: 'link', url: 'https://example.com/?a' }], 1])
  leave('https://example.com/?b')
  assert.deepEqual([news.map((item) => item.type), reloads], [['failed'], 1], 'no page that comes back to leave again')
  artifact.close()
})

test('downloads need a click, and no tools', async () => {
  const open = await setUp()
  assert.equal(open.download(), false)
  open.touch()
  assert.equal(open.download(), true)
  page = withTools
  const closed = await setUp()
  closed.touch()
  assert.equal(closed.download(), false)
})

test('only the page around the artifact is heard, and nothing after it closed', async () => {
  const { artifact, contents, news, window, view } = await setUp()
  const ours = contents.mainFrame as never
  artifact.hear({} as never, { type: 'message', page: 1, data: { type: 'set' } })
  artifact.hear(ours, { type: 'connect', page: 1, path: '/api/v1/artifacts/view/other/' })
  assert.deepEqual(news, [])
  artifact.hear(ours, { type: 'connect', page: 1, path: PATH })
  assert.deepEqual(news, [{ key: 'k', type: 'connect', page: 1 }])
  artifact.tell('another', 1, { type: 'state' })
  assert.deepEqual(contents.sent, [])
  artifact.close()
  artifact.hear(ours, { type: 'message', page: 1, data: { type: 'set' } })
  assert.equal(news.length, 1)
  assert.deepEqual([window.contentView.children, view.webContents.closed], [[], true])
  await assert.rejects(artifact.print('k'), /isn't open/)
})
