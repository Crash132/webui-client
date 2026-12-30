import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import type * as Electron from './lib/electron.ts'
import { loader } from './lib/load.ts'

const { load, close } = await loader()
after(close)
const { Client } = await load<typeof import('../src/main/client.ts')>('src/main/client.ts')
const { ArtifactView } = await load<typeof import('../src/main/artifact.ts')>('src/main/artifact.ts')
const { fake, BrowserWindow } = await load<typeof Electron>('test/lib/electron.ts')

const SERVER = 'https://ai.example'
const ID = '11111111-1111-4111-8111-111111111111'
const PATH = '/api/v1/artifacts/view/secret/'
const BASE = SERVER + PATH
const LOOK = { theme: 'dark' as const, language: 'en', font: '"A" <b>', fontSize: '15px' }

let page: object
beforeEach(() => {
  page = { path: PATH, closed: false, tools: [], state: { a: 1 } }
  fake.views.length = 0
  fake.fetch = async (url) => Object.defineProperty(new Response(JSON.stringify(page)), 'url', { value: url })
})

async function setUp() {
  const auth = { kind: 'apikey', token: 'our-token' }
  const client = new Client({ serverUrl: SERVER, auth, getAuth: () => auth, setAuth() {}, trustedCertificate: () => undefined } as never)
  client.server = { url: SERVER, config: { name: 'Test', version: '0.14.3', features: {} } } as never
  client.live.watch = () => {}
  const window = new BrowserWindow()
  const artifact = new ArtifactView(client, () => window as never)
  const external: string[] = []
  const news: any[] = []
  artifact.openExternal = (url) => external.push(url)
  artifact.news = (item) => news.push(item)
  let menuOpen = (_url: string): void => {}
  artifact.onContents = (_contents, open) => { menuOpen = open }
  const opened = await artifact.open('k', ID, LOOK)
  const view = fake.views.at(-1)!
  const contents = view.webContents
  const ses = view.options.webPreferences.session as Electron.FakeSession
  return {
    artifact, window, view, contents, ses, external, news, opened, menuOpen,
    may: (url: string) => { let ok = false; ses.beforeRequest!({ url }, ({ cancel }) => { ok = !cancel }); return ok },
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
  const { view, window, ses, opened } = await setUp()
  const { session, preload, ...rest } = view.options.webPreferences
  assert.deepEqual(rest, { sandbox: true, contextIsolation: true, nodeIntegration: false, safeDialogs: true, focusOnNavigation: false })
  assert.match(preload, /artifact\.cjs$/)
  assert.deepEqual(window.contentView.children, [view])
  assert.deepEqual(opened, { tools: [], state: { a: 1 } }, 'the window never hears the address of the page')
  assert.equal(ses.permissionCheck!(), false)
  let allowed = true
  ses.permissionRequest!(null, 'media', (ok) => { allowed = ok })
  assert.equal(allowed, false)

  const host = ses.pages.get('yavlo-artifact')!()
  const html = await host.text()
  assert.match(html, /sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"/)
  assert.doesNotMatch(html, /allow-same-origin|our-token|<b>/)
  assert.ok(html.includes(`src="${BASE}?theme=dark&amp;language=en`))
  assert.match(host.headers.get('content-security-policy')!, /^default-src 'none'/)
})

test('an answer with another address than that of an artifact is refused', async () => {
  for (const path of ['/api/v1/auths/', '//evil.example/api/v1/artifacts/view/x/', '/api/v1/artifacts/view/../../auths/', undefined]) {
    page = { path, tools: [] }
    await assert.rejects(setUp(), /makes no sense/, String(path))
  }
  assert.equal(fake.views.length, 0)
})

test('a page with tools reaches only its own files, and any other page only the web', async () => {
  const open = await setUp()
  assert.deepEqual(['https://cdn.example/lib.js', `${BASE}app.js`, 'wss://x.example', 'file:///etc/passwd', 'yavlo-artifact://other/'].map(open.may), [true, true, true, false, false])
  page = withTools
  const closed = await setUp()
  assert.deepEqual([`${BASE}app.js`, 'https://cdn.example/lib.js', `${SERVER}/api/config`, 'wss://x.example', 'file:///etc/passwd'].map(closed.may), [true, false, false, false, false])
  assert.doesNotMatch(await closed.ses.pages.get('yavlo-artifact')!().text(), /allow-downloads/)
  // Even when the server forgets to say so.
  page = { ...withTools, closed: undefined }
  assert.equal((await setUp()).may('https://cdn.example/lib.js'), false)
})

test('links open in the browser, one for each click, and the artifact stays', async () => {
  const { go, touch, contents, external, news } = await setUp()
  assert.equal(go(`${BASE}?theme=dark`), true)
  assert.equal(go('https://example.com/unasked'), false)
  assert.deepEqual(external, [], 'nobody clicked')
  touch()
  assert.equal(go('https://example.com/a'), false)
  assert.equal(go('https://example.com/b'), false)
  touch()
  assert.deepEqual(contents.openHandler!({ url: 'https://example.com/c' }), { action: 'deny' })
  touch()
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'ms-settings:']) assert.equal(go(url), false)
  assert.equal(go('https://example.com/', { main: true }), false)
  assert.deepEqual(external, ['https://example.com/a', 'https://example.com/c'])
  assert.equal(go('https://video.example/', { inside: true }), true, 'a frame in the artifact')
  assert.deepEqual(news, [])
})

test('with tools, a link is asked about first', async () => {
  page = withTools
  const { go, touch, external, news, menuOpen } = await setUp()
  menuOpen('https://example.com/?menu')
  assert.deepEqual([external, news.splice(0)], [[], [{ key: 'k', type: 'link', url: 'https://example.com/?menu' }]])
  touch()
  assert.equal(go('https://example.com/?secret'), false)
  assert.equal(go('https://video.example/', { inside: true }), false)
  assert.deepEqual([external, news], [[], [{ key: 'k', type: 'link', url: 'https://example.com/?secret' }]])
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
