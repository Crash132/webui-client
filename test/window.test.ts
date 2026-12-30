import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { JSDOM } from 'jsdom'
import type { ComponentType } from 'react'
import { loader } from './lib/load.ts'
import { bridgeTo, FakeServer, until } from './lib/server.ts'

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true })
const { window } = dom
for (const key of ['document', 'navigator', 'localStorage', 'HTMLElement', 'Node', 'Event', 'CustomEvent']) {
  Object.defineProperty(globalThis, key, { value: (window as any)[key], configurable: true })
}
class ResizeObserver { observe(): void {} disconnect(): void {} }
Object.assign(globalThis, {
  window, ResizeObserver, innerWidth: 1200, innerHeight: 800,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window),
  dispatchEvent: window.dispatchEvent.bind(window)
})
window.HTMLElement.prototype.scrollTo = () => {}
window.HTMLDialogElement.prototype.showModal = function () { this.open = true }

const { load, close } = await loader()
after(() => { dom.window.close(); return close() })

// React reports what it catches; here that is on purpose.
console.error = () => {}

const { createRoot } = await import('react-dom/client')
const { createElement } = await import('react')
const text = (): string => document.body.textContent ?? ''

const server = new FakeServer()
const click = (element: Element | null | undefined): void => { element!.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) }
const texts = (selector: string, within: ParentNode = document): string[] => [...within.querySelectorAll(selector)].map((e) => e.textContent!)
const message = (id: string, parentId: string | null, role: string, extra: object = {}) =>
  ({ id, parentId, childrenIds: [], role, content: `text of ${id}`, model: 'plain', done: true, timestamp: 1_798_000_000, ...extra })

test('a broken message shows an error in its place, and the rest of the window stays', async () => {
  const chat = server.addChat('Damaged chat')
  const broken = { content: { not: 'text' } }
  const messages = [message('q1', null, 'user'), message('a1', 'q1', 'assistant'), message('q2', 'a1', 'user'), message('a2', 'q2', 'assistant', broken),
    message('q3', 'a2', 'user'), message('a3', 'q3', 'assistant', { sources: [{ source: { name: 'Bad link' }, document: ['x'], metadata: [{ source: 'https://' }] }, { document: 5 }] })]
  server.chats.get(chat)!.chat = { history: { currentId: 'a3', messages: Object.fromEntries(messages.map((m) => [m.id, m])) } }

  Object.assign(window, { app: { ...bridgeTo(server), onCommand: () => () => {} } })
  const { App } = await load<{ App: ComponentType }>('src/renderer/src/App.tsx')
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  createRoot(document.getElementById('root')!).render(createElement(App))
  await store.start()
  await until('the list of chats', () => text().includes('Damaged chat'))
  await store.openChat(chat)
  await until('the chat', () => text().includes('text of q1') || !text().includes('Damaged chat'))

  for (const id of ['q1', 'a1', 'q2', 'q3', 'a3']) assert.ok(text().includes(`text of ${id}`), id)
  assert.equal(document.querySelectorAll('.message').length, 6)
  assert.match(document.querySelectorAll('.message')[3]!.textContent!, /couldn't be shown/)
  assert.ok(text().includes('Bad link'))
  assert.ok(text().includes('Damaged chat'), 'the sidebar is still there')
})

test('many sources are one button that opens a list', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const raw = (file: string) => `https://raw.githubusercontent.com/me/app/main/${file}`
  const urls = Array.from({ length: 60 }, (_, i) => raw(`src/part${i % 6}/file${i}.ts`))
  urls.push('https://github.com/me/app', `https://r.jina.ai/${urls[4]}`, raw('test/index.ts'), raw('src/index.ts'))
  // As older servers save them: without numbers, and with the address in place of a title.
  const sources = urls.map((url) => ({ source: { name: url, url }, document: [`words from ${url}`], metadata: [{ source: url, name: url }] }))
  const chat = server.addChat('Long read')
  const messages = [message('q', null, 'user'), message('a', 'q', 'assistant', { sources, content: 'One [12], two [61] and `[7]`. None [99].' }),
    message('q2', 'a', 'user'), message('a2', 'q2', 'assistant', { sources: sources.slice(0, 3), content: 'Few [2].' })]
  server.chats.get(chat)!.chat = { history: { currentId: 'a2', messages: Object.fromEntries(messages.map((m) => [m.id, m])) } }
  await store.refreshChats()
  await store.openChat(chat)
  await until('the chat', () => text().includes('One'))
  const [long, short] = document.querySelectorAll('.answer') as unknown as [Element, Element]

  const button = long.querySelector('.sources-toggle')!
  assert.equal(button.textContent!.trim(), '63 sources')
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  assert.equal(long.querySelectorAll('.source-row').length, 0)

  // Numbers in the text work while the list is closed.
  assert.deepEqual(texts('.cite', long), ['12', '61'])
  click(long.querySelector('.cite'))
  await until('the source', () => document.querySelector('dialog.source'))
  assert.deepEqual(texts('dialog.source h2, dialog.source blockquote'), ['file11.ts · raw.githubusercontent.com', `words from ${urls[11]}`])
  document.querySelector('dialog.source')!.dispatchEvent(new window.Event('close', { bubbles: true }))
  await until('it to close', () => !document.querySelector('dialog.source'))
  assert.equal(long.querySelectorAll('.source-row').length, 0)

  click(button)
  await until('the list', () => long.querySelector('.source-list'))
  assert.equal(long.querySelectorAll('.source-row').length, 63)
  assert.deepEqual(texts('.source-list h3', long), ['Cited', 'Also read'])
  assert.deepEqual(texts('.source-list h4', long), ['raw.githubusercontent.com'])
  assert.deepEqual(texts('section:first-child .source-row', long), ['12file11.ts· raw.githubusercontent.com', '61app· github.com'])
  const twice = [...long.querySelectorAll('.source-row')].find((row) => row.getAttribute('title') === urls[4])!
  assert.deepEqual(texts('b', twice), ['5', '62'])
  assert.ok(texts('.source-row .name', long).includes('src/index.ts') && texts('.source-row .name', long).includes('test/index.ts'))
  click(twice)
  await until('both readings', () => document.querySelectorAll('dialog.source blockquote').length === 2)

  assert.equal(short.querySelector('.sources-toggle'), null)
  assert.deepEqual(texts('.source-row b', short), ['2', '1', '3'], 'a few are shown directly')
})

test('a part that breaks comes back once it gets something it can show', async () => {
  const { Boundary } = await load<{ Boundary: ComponentType<any> }>('src/renderer/src/components/Boundary.tsx')
  const Part = ({ value }: { value: any }) => createElement('p', null, value.toUpperCase())
  const place = document.body.appendChild(document.createElement('div'))
  const root = createRoot(place)
  const show = (value: unknown): void => root.render(createElement(Boundary, { resetOn: [value], fallback: 'broken' }, createElement(Part, { value })))
  show(5)
  await until('the error', () => place.textContent === 'broken')
  show('fine')
  await until('the part', () => place.textContent === 'FINE')
})
