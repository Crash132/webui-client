import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import type { Site } from '../../src/shared/artifacts.ts'
import type { ArtifactNews } from '../../src/shared/types.ts'

/** What the page makes of artifacts, with a stand-in for Swift. The app's own tests have the other half. */

const ID = '11111111-2222-4333-8444-555555555555'
const PATH = '/api/v1/artifacts/view/secret/'
const LOOK = { theme: 'dark', language: 'en', font: 'sans', fontSize: 16 } as never

/** What the stand-in was asked to do, apart from requests to the server. */
let calls: [string, ...unknown[]][] = []
let news: ArtifactNews[] = []
let server: { version: string; closed: boolean; tools: object[] }
let saved = '{}'
/** Where addresses lead that pass a request on. */
let leads: Record<string, string> = {}

const swift: Record<string, (...args: any[]) => unknown> = {
  state: () => ({ server: { url: 'https://ai.example.org' }, user: { id: 'me' }, sites: saved }),
  request: (method: string) => JSON.stringify(method === 'GET' ? { version_id: server.version, data: 'the page' }
    : { path: PATH, closed: server.closed, tools: server.tools, state: { done: [1] } }),
  isPublic: (address: string) => address === '8.8.8.8',
  follow: (url: string) => leads[url] ?? null,
  saveSites: (json: string) => { saved = json }
}
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { webkit: { messageHandlers: { yavlo: {
  async postMessage({ call, args }: { call: string; args: unknown[] }) {
    if (call !== 'request' && call !== 'state') calls.push([call, ...args])
    return { ok: true, value: swift[call]?.(...args) ?? null }
  }
} } } }) })

const { artifacts } = await import('../web/artifacts.ts')
const page = artifacts((title, extension) => `${title}.${extension}`)
page.onArtifact((one) => news.push(one))

const hear = (value: object): void => void window.hearNative('artifact', { artifact: 'key', ...value })
const open = async () => {
  const reply = await page.openArtifact('key', ID, LOOK)
  assert.ok(reply.ok, reply.ok ? '' : reply.message)
  return reply.data
}
const opened = (): any => calls.findLast(([call]) => call === 'openArtifact')![2]
/** What the page is told about the sites that an artifact wanted to connect to. */
async function sites(): Promise<Site[]> {
  news = []
  await wait(200)
  const last = news.at(-1)
  return last?.type === 'sites' ? last.sites : []
}

beforeEach(() => {
  page.closeArtifact()
  calls = []
  news = []
  saved = '{}'
  leads = {}
  server = { version: 'one', closed: false, tools: [] }
})

test('an artifact opens with what the server knows about it', async () => {
  assert.deepEqual(await open(), { tools: [], state: { done: [1] }, sites: [] })
  assert.deepEqual(calls, [['openArtifact', ID, { key: 'key', path: PATH, look: 'theme=dark&language=en&font=sans&fontSize=16', isClosed: false, sites: [] }]])
  for (const odd of ['../../users', 'https://elsewhere.example', '']) assert.equal((await page.openArtifact('key', odd, LOOK)).ok, false)
})

test('it asks about sites, and a choice is for one version', async () => {
  await open()
  hear({ type: 'blocked', url: 'https://cdn.example.com/a.js' })
  hear({ type: 'blocked', url: 'https://cdn.example.com/b.js' })
  hear({ type: 'blocked', url: 'data:text/plain,a' })
  assert.deepEqual(await sites(), [{ name: 'cdn.example.com', choice: null }])
  await page.chooseSites('key', ['cdn.example.com'], 'allowed')

  assert.deepEqual((await open()).sites, [{ name: 'cdn.example.com', choice: 'allowed' }])
  assert.deepEqual(opened().sites, ['cdn.example.com'])
  server.version = 'two'
  assert.deepEqual([(await open()).sites, opened().sites], [[], []])
  server.version = 'one'
  await open()
  await page.chooseSites('key', ['cdn.example.com'], null)
  assert.equal(saved, '{}')
  assert.deepEqual((await open()).sites, [])
})

test('some sites can never be allowed', async () => {
  const wanted = ['http://plain.example.com/', 'https://10.0.0.1/', 'https://8.8.8.8/', 'https://[2001:db8::1]/', 'https://router.local/', 'https://ai.example.org/api', 'wss://chat.example.com/']
  const expected = [['http://plain.example.com', 'plain'], ['10.0.0.1', 'network'], ['8.8.8.8', undefined], ['[2001:db8::1]', 'network'], ['router.local', 'network'], ['ai.example.org', 'server'], ['chat.example.com', undefined]]
  await open()
  for (const url of wanted) hear({ type: 'blocked', url })
  assert.deepEqual((await sites()).map(({ name, never }) => [name, never]), expected)
  await page.chooseSites('key', expected.map(([name]) => name!), 'allowed')
  await open()
  assert.deepEqual(opened().sites, ['8.8.8.8', 'chat.example.com'])
})

test('with tools, an artifact reaches nothing but its own files', async () => {
  // Also if the server should forget to say so.
  server.tools = [{ name: 'gmail.read' }]
  await open()
  assert.equal(opened().isClosed, true)
  hear({ type: 'blocked', url: 'https://cdn.example.com/a.js' })
  assert.deepEqual(await sites(), [{ name: 'cdn.example.com', choice: null, never: 'tools' }])
  await page.chooseSites('key', ['cdn.example.com'], 'allowed')
  await open()
  assert.deepEqual(opened().sites, [])
})

test('a site that leads on to another one asks about that one', async () => {
  const url = 'https://pictures.example.com/1'
  leads[url] = 'https://files.example.net/1.jpg'
  await open()
  hear({ type: 'blocked', url })
  await sites()
  await page.chooseSites('key', ['pictures.example.com'], 'allowed')
  await open()
  hear({ type: 'blocked', url })
  hear({ type: 'blocked', url })
  assert.deepEqual(await sites(), [{ name: 'pictures.example.com', choice: 'allowed' }, { name: 'files.example.net', choice: null }])
  assert.equal(calls.filter(([call]) => call === 'follow').length, 1)
})

test('an allowed site that leads into a home network is taken back, for good', async () => {
  await open()
  hear({ type: 'blocked', url: 'https://trick.example.com/' })
  await sites()
  await page.chooseSites('key', ['trick.example.com'], 'allowed')
  await open()
  hear({ type: 'refused', site: 'trick.example.com', why: 'network' })
  assert.deepEqual(await sites(), [{ name: 'trick.example.com', choice: null, never: 'network' }])
  assert.equal(saved, '{}')
  await open()
  hear({ type: 'blocked', url: 'https://trick.example.com/' })
  assert.deepEqual(await sites(), [{ name: 'trick.example.com', choice: null, never: 'network' }])
})

test('only its own page talks with the app', async () => {
  await open()
  hear({ type: 'connect', page: 1, path: '/api/v1/artifacts/view/other/' })
  hear({ type: 'message', page: 2, data: '{"type":"state"}', artifact: 'another' })
  hear({ type: 'message', page: 2, data: '"text"' })
  assert.deepEqual(news, [])
  hear({ type: 'connect', page: 1, path: `${PATH}index.html` })
  hear({ type: 'message', page: 1, data: '{"type":"state"}' })
  hear({ type: 'back' })
  assert.deepEqual(news, [{ key: 'key', type: 'connect', page: 1 }, { key: 'key', type: 'message', page: 1, data: { type: 'state' } }, { key: 'key', type: 'back' }])

  page.tellArtifact('key', 1, { type: 'result' } as never)
  page.tellArtifact('another', 1, { type: 'result' } as never)
  assert.deepEqual(calls.filter(([call]) => call === 'tellArtifact'), [['tellArtifact', 1, '{"type":"result"}']])
  page.closeArtifact()
  hear({ type: 'message', page: 1, data: '{"type":"state"}' })
  assert.equal(news.length, 3)
  assert.equal((await page.printArtifact('key')).ok, false)
})

test('it says what went wrong', async () => {
  await open()
  for (const status of [undefined, 0, 401, 500]) hear({ type: 'failed', status })
  assert.deepEqual(news.map((one) => one.type === 'failed' && one.message), [
    'This artifact stopped working. Choose Refresh to start it again.', "Couldn't load this artifact from the server.",
    'This page has expired. Choose Refresh to open it again.', 'The server returned an error (500).'
  ])
})
