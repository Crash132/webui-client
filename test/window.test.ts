import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { JSDOM } from 'jsdom'
import type { ComponentType } from 'react'
import type { Site } from '../src/shared/artifacts.ts'
import { loader } from './lib/load.ts'
import { bridgeTo, FakeServer, until } from './lib/server.ts'

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true })
const { window } = dom
for (const key of ['document', 'navigator', 'localStorage', 'HTMLElement', 'HTMLImageElement', 'Node', 'Event', 'CustomEvent']) {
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

test('an old reply has a card that opens its artifact beside the chat, or over it', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const list = server.addArtifact('Packing list')
  server.addArtifact('Team calendar', { user: { id: 'x', name: 'Ann' } })
  const output = [
    { type: 'function_call', call_id: 'c', name: 'manage_artifact', arguments: '{"method":"create"}' },
    { type: 'function_call_output', call_id: 'c', output: [{ type: 'input_text', text: JSON.stringify({ status: 'success', id: list.id, title: list.title }) }] },
    { type: 'message', content: [{ type: 'output_text', text: 'Here it is.' }] }
  ]
  const chat = server.addChat('Trip')
  const messages = [message('q', null, 'user'), message('a', 'q', 'assistant', { content: '', output })]
  server.chats.get(chat)!.chat = { history: { currentId: 'a', messages: Object.fromEntries(messages.map((m) => [m.id, m])) } }
  await store.openChat(chat)
  await until('the card', () => document.querySelector('.artifact-card'))
  assert.equal(document.querySelector('.artifact'), null)
  click(document.querySelector('.artifact-card'))
  await until('the page', () => document.querySelector('.artifact-page') && server.artifactView.placed)
  assert.equal(document.querySelector('.artifact h2')!.textContent, 'Packing list')
  assert.deepEqual([...document.querySelectorAll('.artifact .top button')].map((b) => b.getAttribute('aria-label')),
    ['Refresh', 'Open in browser', 'Print or save as PDF', 'Permissions', 'Close artifact'])
  click(document.querySelector('.artifact [aria-label="Open in browser"]'))
  assert.equal(server.artifactView.external.at(-1), `http://server/artifacts/${list.id}`)

  // Nothing of ours can be drawn over it, so it makes way for a dialog.
  const uncover = (await load<typeof import('../src/renderer/src/lib/covers.ts')>('src/renderer/src/lib/covers.ts')).cover()
  await until('it to make way', () => server.artifactView.placed === null)
  uncover()
  await until('it to come back', () => server.artifactView.placed !== null)

  const divider = document.querySelector('.divider')!
  const width = Number(divider.getAttribute('aria-valuenow'))
  divider.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  await until('the panel to grow', () => Number(document.querySelector('.divider')!.getAttribute('aria-valuenow')) === width + 40)

  Object.assign(globalThis, { innerWidth: 700 })
  window.dispatchEvent(new window.Event('resize'))
  await until('it to cover the chat', () => document.querySelector('.workspace.covered'))
  assert.ok(document.querySelector('main')!.hasAttribute('inert'))
  assert.equal(document.querySelector('.divider'), null)
  click(document.querySelector('.artifact .back'))
  await until('the chat', () => !document.querySelector('.artifact'))
  assert.ok(!document.querySelector('main')!.hasAttribute('inert'))
  Object.assign(globalThis, { innerWidth: 1200 })
  window.dispatchEvent(new window.Event('resize'))
})

test('the sidebar has a list of artifacts, with search', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const button = (label: string) => [...document.querySelectorAll('.sidebar button')].find((b) => b.textContent!.trim() === label)
  if (!document.querySelector('.sidebar')) click(document.querySelector('[aria-label="Show sidebar"]'))
  await until('the button', () => button('Artifacts'))
  click(button('Artifacts'))
  const titles = () => texts('.sidebar .chat-title')
  await until('the list', () => titles().some((title) => title.startsWith('Team calendar')))
  assert.deepEqual(titles(), ['Packing list', 'Team calendar · Ann'])

  const search = document.querySelector<HTMLInputElement>('.sidebar input')!
  const type = (value: string): void => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(search, value)
    search.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  type('cal')
  await until('what was found', () => titles().length === 1)
  click(document.querySelector('.sidebar .chat-title'))
  await until('the artifact', () => document.querySelector('.artifact h2')?.textContent === 'Team calendar')
  type('nothing like it')
  await until('the answer', () => text().includes('Nothing matches "nothing like it"'))
  store.closeArtifact()
  click(button('Back to chats'))
  await until('the chats', () => titles().includes('Long read'))
})

/** A chat with one reply, which made these. */
function chatThatMade(title: string, artifacts: { id: string; title: string }[]): string {
  const output = artifacts.flatMap(({ id, title }) => [
    { type: 'function_call', call_id: id, name: 'manage_artifact', arguments: '{"method":"create"}' },
    { type: 'function_call_output', call_id: id, output: [{ type: 'input_text', text: JSON.stringify({ status: 'success', id, title }) }] }
  ])
  const chat = server.addChat(title)
  const messages = [message('q', null, 'user'), message('a', 'q', 'assistant', { content: '', output })]
  server.chats.get(chat)!.chat = { history: { currentId: 'a', messages: Object.fromEntries(messages.map((m) => [m.id, m])) } }
  return chat
}

test('a chat with artifacts has a button at the top, and several come as a list', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const made = [server.addArtifact('Shopping list'), server.addArtifact('Route map')]
  const button = () => document.querySelector('main .icon.counted')
  store.startNewChat()
  await until('an empty chat', () => !button())
  await store.openChat(chatThatMade('One', made.slice(0, 1)))
  await until('the button', button)
  assert.deepEqual([button()!.textContent, button()!.getAttribute('aria-pressed')], ['', 'false'])
  click(button())
  await until('the artifact', () => document.querySelector('.artifact h2')?.textContent === 'Shopping list' && document.querySelector('.artifact-page'))
  assert.equal(document.querySelector('.all-artifacts'), null, 'there is no list to go back to')
  assert.equal(button()!.getAttribute('aria-pressed'), 'true')
  click(button())
  await until('it to close', () => !document.querySelector('.artifact'))

  await store.openChat(chatThatMade('Two', made))
  await until('the count', () => button()?.textContent === '2')
  click(button())
  await until('the list', () => document.querySelector('.artifact-list'))
  assert.deepEqual(texts('.artifact-list b'), ['Route map', 'Shopping list'], 'the latest first')
  click(document.querySelector('.artifact-list .artifact-card'))
  await until('the map', () => document.querySelector('.artifact h2')?.textContent === 'Route map')
  click(document.querySelector('.all-artifacts'))
  await until('the list again', () => document.querySelector('.artifact-list'))
  click(button())
  await until('the list to close', () => !document.querySelector('.artifact'))
})

test('a bar asks about the sites an artifact wants, and the choices can be taken back', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const view = server.artifactView
  view.chosen.length = 0
  await store.openArtifact(server.addArtifact('Map').id, 'Map')
  const bar = () => document.querySelector('.site-bar')
  const buttons = () => [...bar()!.querySelectorAll('button')]
  const wants = async (...sites: Site[]): Promise<void> => {
    view.emit({ key: view.key!, type: 'sites', sites })
    await until('the bar', () => sites.every(({ name }) => bar()?.textContent!.includes(name)))
  }
  assert.equal(bar(), null)
  await wants({ name: 'cdn.jsdelivr.net', choice: null })
  assert.match(bar()!.textContent!, /^This artifact wants to connect to cdn\.jsdelivr\.net.*can receive whatever is in the page/)
  assert.deepEqual(texts('button', bar()!), ['Keep blocked', 'Allow'])
  assert.ok(buttons().every((b) => b.disabled), 'a click that was meant for something else')
  await until('the buttons', () => buttons().every((b) => !b.disabled))
  // One more site, and the choice is another one.
  const asks: Site[] = [{ name: 'cdn.jsdelivr.net', choice: null }, { name: 'tiles.example', choice: null }]
  await wants(...asks)
  assert.ok(buttons().every((b) => b.disabled))
  assert.deepEqual(texts('li', bar()!), ['cdn.jsdelivr.net', 'tiles.example'])
  view.emit({ key: view.key!, type: 'sites', sites: [...asks, { name: '192.168.1.5', choice: null, never: 'network' }] })
  await until('the buttons again', () => buttons().every((b) => !b.disabled))
  assert.doesNotMatch(bar()!.textContent!, /192/)
  view.sites = [{ name: 'cdn.jsdelivr.net', choice: 'allowed' }, { name: 'tiles.example', choice: 'allowed' }]
  click(buttons()[1])
  await until('the choice', () => view.chosen.length)
  assert.deepEqual(view.chosen, [[['cdn.jsdelivr.net', 'tiles.example'], 'allowed']])
  await until('it to start over', () => !bar() && document.querySelector('.artifact-page'))

  // What can't be allowed has no such button.
  view.emit({ key: view.key!, type: 'sites', sites: [...view.sites, { name: '192.168.1.5', choice: null, never: 'network' }] })
  await until('the bar', bar)
  assert.match(bar()!.textContent!, /stopped.*192\.168\.1\.5.*own network/)
  assert.deepEqual(texts('button', bar()!), ['OK'])

  click(document.querySelector('.artifact [aria-label="Permissions"]'))
  await until('the dialog', () => document.querySelector('dialog.access'))
  assert.deepEqual(texts('dialog.access li'), ['cdn.jsdelivr.netAllowedTake back', 'tiles.exampleAllowedTake back', '192.168.1.5Never allowed. It is on this computer or your own network.'])
  view.sites = view.sites.slice(1)
  click(document.querySelector('dialog.access li button'))
  await until('it to be gone', () => document.querySelectorAll('dialog.access li').length === 1)
  assert.deepEqual(view.chosen.at(-1), [['cdn.jsdelivr.net'], null])
  view.sites = []
  store.closeArtifact()
})

test('a chat whose model is gone says so, and lets someone pick another', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const id = server.addChat('Old chat', { chat: { models: ['retired'], history: { currentId: 'q', messages: { q: message('q', null, 'user') } } } })
  await store.openChat(id)
  await until('the banner', () => document.querySelector('.chat .banner'))
  assert.match(document.querySelector('.chat .banner')!.textContent!, /uses retired, which isn't available/)
  assert.ok(document.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.disabled)
  click(document.querySelector('.chat .banner button'))
  await until('the list of models', () => document.querySelector('.panel.models .options button'))
  click(document.querySelector('.panel.models .options button'))
  await until('the banner to go', () => !document.querySelector('.chat .banner'))
  await until('the pick to be saved', () => server.chats.get(id)!.chat.models[0] === 'plain')
})

test('an Image button only where the server would make one for every message, and videos open in the browser', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const button = (): Element | undefined => [...document.querySelectorAll('.composer-bar .toggle')].find((e) => e.textContent!.includes('Image'))
  const pressed = (): string | null | undefined => button()?.getAttribute('aria-pressed')
  store.startNewChat()
  await until('the composer', () => document.querySelector('.composer-bar'))
  assert.equal(button(), undefined)
  server.config.features.enable_image_generation = true
  server.user.permissions = { features: { image_generation: true } }
  store.catchUp()
  await until('images to be on offer', () => store.imagesFor(store.currentChat(store.getState()), store.getState()) === 'auto')
  assert.equal(button(), undefined, 'the model decides')
  server.models[0].info = { params: { function_calling: 'legacy' } }
  store.catchUp()
  await until('the button', () => pressed() === 'false')
  click(button())
  await until('the button to be on', () => pressed() === 'true')
  server.models[0].info = { params: { function_calling: 'legacy' }, meta: { capabilities: { image_generation: false } } }
  store.catchUp()
  await until('the button to go', () => !button())

  const video = { type: 'video', name: 'waves.mp4', url: '/api/v1/files/v1/content' }
  const id = server.addChat('Waves', { chat: { models: ['plain'], history: { currentId: 'a', messages: { q: message('q', null, 'user'), a: message('a', 'q', 'assistant', { files: [video] }) } } } })
  await store.openChat(id)
  await until('the video', () => texts('.artifact-card').some((card) => card.includes('waves.mp4')))
  click([...document.querySelectorAll('.artifact-card')].find((card) => card.textContent!.includes('waves.mp4')))
  assert.equal(server.artifactView.external.at(-1), `http://server/c/${id}`)
})

test('a right-click on a picture says which one it is, also when it is shown large', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const red = 'data:image/png;base64,iVBORw0K', blue = 'data:image/png;base64,iVBORw0L'
  const files = [{ type: 'image', url: red, name: 'red fox.png' }, { type: 'image', url: blue }]
  const messages = { q: message('q', null, 'user'), a: message('a', 'q', 'assistant', { files, content: `![chart](${red})` }) }
  await store.openChat(server.addChat('Pictures', { chat: { models: ['plain'], history: { currentId: 'a', messages } } }))
  await until('the pictures', () => document.querySelectorAll('.answer img').length === 3)
  const { pointedAt } = server.artifactView
  const rightClick = (element: Element): void => { element.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true })) }
  document.querySelectorAll('.answer img').forEach(rightClick)
  rightClick(document.querySelector('.answer')!)
  assert.deepEqual(pointedAt.splice(0), [[red, 'chart'], [red, 'red fox.png'], [blue, '']])
  click(document.querySelector('.thumb'))
  await until('the large one', () => document.querySelector('dialog.image img'))
  rightClick(document.querySelector('dialog.image img')!)
  assert.deepEqual(pointedAt, [[red, 'red fox.png']])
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

test('a reply says so while the server compacts the chat', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  // Only while it goes on: afterwards the server takes this step out, or marks it as done.
  const step = (status: string) => ({ type: 'open_webui:context_compaction', id: 'cc', status })
  const add = (title: string): { chat: string; reply: string } => {
    const chat = server.addChat(title)
    const reply = `${chat}-a`
    const messages = [message(`${chat}-q`, null, 'user', { childrenIds: [reply] }), message(reply, `${chat}-q`, 'assistant', { content: '', done: false, timestamp: Date.now() / 1000 - 60 })]
    server.chats.get(chat)!.chat = { history: { currentId: reply, messages: Object.fromEntries(messages.map((m) => [m.id, m])) } }
    return { chat, reply }
  }
  const tell = ({ chat, reply }: { chat: string; reply: string }, output: object[]): void =>
    server.emit({ events: [{ chat_id: chat, message_id: reply, data: { type: 'chat:completion', data: { output } } }] })
  const waiting = (): string | undefined => document.querySelector('.waiting-reply')?.textContent ?? undefined

  const open = add('Long chat')
  await store.openChat(open.chat)
  await until('the reply', () => waiting() !== undefined)
  tell(open, [step('in_progress')])
  await until('the news', () => waiting() === 'Compacting context…')
  tell(open, [])
  await until('the model to be next', () => /^Waiting for the model to start, \d+ s$/.test(waiting() ?? ''))
  // It can also happen between two tool calls, even after some text.
  const said = { type: 'message', id: 'm', content: [{ type: 'output_text', text: 'Let me look.' }] }
  tell(open, [said, step('in_progress')])
  await until('the news after some text', () => waiting() === 'Compacting context…' && text().includes('Let me look.'))
  tell(open, [said, step('completed')])
  await until('the text to go on', () => waiting() === undefined)
  server.finish(open.chat, open.reply)

  // The saved chat doesn't mention it, so what came in before the chat was opened has to do.
  const later = add('Opened later')
  tell(later, [step('in_progress')])
  await store.openChat(later.chat)
  await until('the news in a chat opened meanwhile', () => waiting() === 'Compacting context…')
  tell(later, [])
  await until('the end of it', () => waiting() !== 'Compacting context…')
  server.finish(later.chat, later.reply)
  await until('the reply to end', () => waiting() === undefined)
})

test('numbers become citations once their sources arrive', async () => {
  const { Markdown } = await load<typeof import('../src/renderer/src/components/Markdown.tsx')>('src/renderer/src/components/Markdown.tsx')
  const place = document.createElement('div')
  const root = createRoot(place)
  const cited = (): string[] => texts('.cite', place)
  root.render(createElement(Markdown, { text: 'A fact [1].', sources: 0 }))
  await until('the text', () => place.textContent!.includes('A fact [1].'))
  assert.deepEqual(cited(), [])
  root.render(createElement(Markdown, { text: 'A fact [1].', sources: 1 }))
  await until('the citation', () => cited().length === 1)
  root.render(createElement(Markdown, { text: 'A fact [1].', sources: 0 }))
  await until('plain text again', () => !cited().length)
  root.unmount()
})

test('Code has a list and models of its own', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const model_controls = { reasoning_effort: { label: 'Reasoning effort', options: { low: { label: 'Low' }, high: { label: 'High' }, default: { label: 'Default' } } } }
  const agent = (name: string) => ({ id: `agent:pc:${name.replace(/\//g, ':')}`, name, owned_by: 'machine', info: { params: { model_controls }, meta: { capabilities: {} } } })
  const { CODE_MODEL } = await load<typeof import('../src/shared/code.ts')>('src/shared/code.ts')
  server.config.features.enable_folders = true
  const folder = server.addFolder('Code', { is_expanded: true })
  server.addChat('Fix the parser', { folder_id: folder })
  const button = (label: string): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === label)
  const list = (): string[] => texts('.chat-list .chat-title')
  store.startNewChat()
  await until('folders to be on', () => store.getState().app!.server!.config.features.enable_folders)
  await store.refreshChats()
  await until('the sections', () => button('New section'))
  assert.equal(list().includes('Fix the parser') || list().includes('Code'), false)
  assert.ok(button('Temporary chat'))

  click(button('Code'))
  await until('the list', () => list().includes('Fix the parser'))
  assert.deepEqual(list(), ['Fix the parser'])
  await until('what is wrong', () => /no machine to run Code on/.test(document.querySelector('.banner')?.textContent ?? ''))
  assert.equal(button('Temporary chat'), undefined)
  assert.equal(document.querySelector('.suggestions'), null)

  server.machines = [{ id: 'pc', name: 'My PC' }, { id: 'nas', name: 'NAS' }]
  server.agents = { pc: [agent('opencode/omlx/Other'), agent(CODE_MODEL)] }
  click(button('Try again'))
  await until('the choice', () => button('My PC'))
  click(button('My PC'))
  await until('the greeting', () => text().includes('Works in /home/user/workspace on My PC.'))
  await until('it to be ready', () => !document.querySelector('.banner, .dock [role=status]'))
  click(document.querySelector('.model-picker button'))
  await until('the models', () => document.querySelector('.model-picker .options'))
  assert.deepEqual(texts('.model-picker .options button b'), ['opencode/omlx/Other', CODE_MODEL])
  assert.equal(button('Use for new chats'), undefined)

  // The agent has a Default of its own, so the app doesn't add another.
  const efforts = (): string[] => texts('.model-control [role=menuitemradio]')
  const chosen = (): string[] => texts('.model-control [aria-checked=true]')
  click(button('Reasoning effort: Default'))
  await until('the efforts', () => efforts().length)
  assert.deepEqual([efforts(), chosen()], [['Low', 'High', 'Default'], ['Default']])
  click([...document.querySelectorAll('.model-control button')].find((b) => b.textContent === 'High'))
  await until('the pick', () => button('Reasoning effort: High'))
  click(button('Reasoning effort: High'))
  await until('the efforts again', () => efforts().length)
  assert.deepEqual(chosen(), ['High'])
  click([...document.querySelectorAll('.model-control button')].find((b) => b.textContent === 'Default'))
  await until('the default', () => button('Reasoning effort: Default'))
  assert.equal(Object.values(store.getState().picks).some((picks) => picks.reasoning_effort === 'default'), true, 'sent, as the agent may remember the last one')

  // Neither pinned nor moved, as it would vanish from here.
  click(button('Options for Fix the parser'))
  await until('the menu', () => button('Export'))
  assert.deepEqual([button('Pin'), button('Move to section…')], [undefined, undefined])

  click(button('Back to chats'))
  await until('the other list', () => list().includes('Damaged chat'))
  assert.equal(list().includes('Fix the parser'), false)
  assert.ok(button('Code') && button('Artifacts'))
})

test('a picture is uploaded, so that the model can hand it to its tools', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const uploads: unknown[][] = []
  const { app } = window as unknown as { app: Record<string, unknown> }
  app.upload = async (name: string, type: string, bytes: ArrayBuffer, read: boolean) => { uploads.push([name, type, bytes.byteLength, read]); return { ok: true, data: { id: 'pic1' } } }
  app.dataUrl = async (path: string) => (path === '/api/v1/files/pic1/content' ? { ok: true, data: 'data:image/png;base64,eA==' } : { ok: false, status: 404, message: path })
  Object.assign(globalThis, { createImageBitmap: async () => ({ width: 10, height: 10, close() {} }) })
  store.startNewChat()
  await until('an empty chat', () => !document.querySelector('.message') && document.querySelector('.composer input[type=file]'))
  const picker = document.querySelector<HTMLInputElement>('.composer input[type=file]')!
  Object.defineProperty(picker, 'files', { value: [new File(['x'], 'cat.png', { type: 'image/png' })], configurable: true })
  picker.dispatchEvent(new window.Event('change', { bubbles: true }))
  await until('the picture', () => document.querySelector('.attachments img')?.getAttribute('src') === 'data:image/png;base64,eA==')
  assert.deepEqual(uploads, [['cat.png', 'image/png', 1, false]])
  const asked = server.asked.length
  await until('the button', () => !document.querySelector<HTMLButtonElement>('.send')!.disabled)
  click(document.querySelector('.send'))
  await until('the message', () => server.asked.length > asked)
  assert.deepEqual(server.asked.at(-1).user_message.files, [{ type: 'image', id: 'pic1', url: 'pic1', name: 'cat.png', content_type: 'image/png' }])
})

test('the tasks of a reply are above the message box, fold into one line, and go away at the end', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  server.instant = false
  store.startNewChat()
  await store.send(store.getState().current, 'Do all of it', [])
  const chat = () => store.currentChat(store.getState())
  await until('the chat', () => chat().id && chat().streaming)
  const { id, streaming } = chat()
  const say = (...statuses: string[]): void => server.emit({ events: [{ chat_id: id!, message_id: streaming!.messageId,
    data: { type: 'chat:message:todos', data: { todos: statuses.map((status, i) => ({ id: `${i}`, content: `Step ${i + 1}`, status })) } } }] })
  const list = () => document.querySelector('.dock .tasks')
  assert.equal(list(), null)
  say('completed', 'in_progress', 'pending')
  await until('the tasks', list)
  assert.equal(list()!.nextElementSibling!.classList.contains('composer'), true)
  assert.equal(list()!.querySelector('button')!.textContent!.trim(), '1 of 3 tasks done')
  assert.deepEqual([...list()!.querySelectorAll('li')].map((li) => li.getAttribute('aria-label')), ['Step 1, Done', 'Step 2, Doing now', 'Step 3, To do'])

  click(list()!.querySelector('button'))
  await until('it to fold', () => !list()!.querySelector('ol'))
  assert.match(list()!.textContent!, /1 of 3 tasks done.*Step 2/)
  say('completed', 'completed', 'completed')
  await until('it to go away', () => !list())
  // It stays folded.
  say('completed', 'completed', 'in_progress')
  await until('the tasks again', list)
  assert.equal(list()!.querySelector('ol'), null)

  server.finish(id!, streaming!.messageId)
  await until('the end', () => !chat().streaming)
  await until('it to be gone', () => !list())
  server.instant = true
})

test('an artifact can be deleted from the list, after a question', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const doomed = server.addArtifact('Doomed page')
  if (!document.querySelector('.sidebar')) click(document.querySelector('[aria-label="Show sidebar"]'))
  const button = (label: string, within = '.sidebar') => [...document.querySelectorAll(`${within} button`)].find((b) => b.textContent!.trim() === label)
  await until('the button', () => button('Artifacts'))
  click(button('Artifacts'))
  const options = (title: string) => document.querySelector(`.sidebar [aria-label="Options for ${title}"]`)
  await until('the list', () => options('Doomed page'))
  assert.ok(texts('.sidebar .chat-title').includes('Team calendar · Ann'))
  assert.equal(options('Team calendar'), null, "someone else's has no menu")
  await store.openArtifact(doomed.id, doomed.title)

  const choose = async (): Promise<void> => {
    click(options('Doomed page'))
    await until('the menu', () => button('Delete'))
    click(button('Delete'))
    await until('the question', () => button('Delete artifact', 'dialog'))
  }
  await choose()
  assert.match(document.querySelector('dialog')!.textContent!, /"Doomed page" and everything saved in it.*can't be undone/)
  click(button('Cancel', 'dialog'))
  await until('it to close', () => !document.querySelector('dialog'))
  assert.ok(server.artifacts.has(doomed.id))

  await choose()
  click(button('Delete artifact', 'dialog'))
  await until('it to go', () => !options('Doomed page') && !document.querySelector('.artifact'))
  assert.equal(server.artifacts.has(doomed.id), false)
  click(button('Back to chats'))
})

test('an unsent message and its files are still there after a new chat', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  const box = (): HTMLTextAreaElement => document.querySelector<HTMLTextAreaElement>('.composer textarea')!
  const type = (words: string): void => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), words)
    box().dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  const inChat = (words: string) => until(words, () => text().includes(words))
  const { app } = window as unknown as { app: Record<string, unknown> }
  let arrive = (_: unknown): void => {}
  app.upload = () => new Promise((resolve) => { arrive = resolve })
  const [draft, other] = ['Draft', 'Other'].map((name) => server.addChat(name, { chat: { models: ['plain'], history: { currentId: name, messages: { [name]: message(name, null, 'user') } } } }))

  await store.openChat(draft!)
  await inChat('text of Draft')
  type('Not finished yet')
  const picker = document.querySelector<HTMLInputElement>('.composer input[type=file]')!
  Object.defineProperty(picker, 'files', { value: [new File(['x'], 'notes.txt', { type: 'text/plain' })], configurable: true })
  picker.dispatchEvent(new window.Event('change', { bubbles: true }))
  await until('the file', () => texts('.composer .file').includes('notes.txt'))
  assert.equal(document.querySelector<HTMLButtonElement>('.send')!.disabled, true, 'still uploading')
  const before = server.asked.length
  box().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await until('the reason', () => text().includes('notes.txt isn\'t ready yet'))
  assert.equal(server.asked.length, before)
  assert.equal(box().value, 'Not finished yet')

  store.startNewChat()
  await until('an empty chat', () => !document.querySelector('.message'))
  assert.equal(box().value, '')
  assert.deepEqual(texts('.composer .file'), [])
  // The upload ends while another chat is in view.
  arrive({ ok: true, data: { id: 'f1', filename: 'notes.txt' } })
  await store.openChat(other!)
  await inChat('text of Other')
  assert.equal(box().value, '')
  store.startNewChat()
  await store.openChat(draft!)
  await inChat('text of Draft')
  assert.equal(box().value, 'Not finished yet')
  assert.deepEqual(texts('.composer .file'), ['notes.txt'])
  await until('the button', () => !document.querySelector<HTMLButtonElement>('.send')!.disabled)

  const asked = server.asked.length
  click(document.querySelector('.send'))
  await until('the message', () => server.asked.length > asked)
  assert.equal(server.asked.at(-1).user_message.content, 'Not finished yet')
  assert.equal(server.asked.at(-1).user_message.files[0].id, 'f1')
  assert.equal(box().value, '')
  store.startNewChat()
  await store.openChat(draft!)
  await inChat('text of Draft')
  assert.equal(box().value, '', 'what was sent is gone')
})

test('Ctrl+F finds text in the chat, and Enter goes through the places', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  // What jsdom doesn't have.
  const highlights = new Map<string, Set<StaticRange>>()
  Object.assign(globalThis, {
    Highlight: class extends Set { constructor(...ranges: unknown[]) { super(ranges) } }, CSS: { highlights },
    MutationObserver: window.MutationObserver, StaticRange: window.StaticRange, getSelection: () => window.getSelection(), getComputedStyle: window.getComputedStyle
  })
  window.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 10, left: 0, right: 10 }) as DOMRect
  const messages = { q: message('q', null, 'user', { content: 'About otters' }), a: message('a', 'q', 'assistant', { content: 'An **otter** is no cat. Otters swim.' }) }
  const id = server.addChat('Animals', { chat: { models: ['plain'], history: { currentId: 'a', messages } } })
  const press = (key: string, target: EventTarget = window, more: object = {}) =>
    target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }))
  const input = () => document.querySelector<HTMLInputElement>('.find input')
  const says = (words: string) => until(words, () => texts('.find [role=status]')[0] === words)
  const type = (words: string): void => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input(), words)
    input()!.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  const current = () => [...highlights.get('find-current')!].map((place) => place.startContainer.textContent)

  store.startNewChat()
  await until('an empty chat', () => !document.querySelector('.message'))
  press('f', window, { ctrlKey: true })
  await store.openChat(id)
  await until('the chat', () => text().includes('Otters swim'))
  assert.equal(input(), null, 'nothing to search in before')
  // On a Mac this is for full screen, which the menu only hears about if the page leaves it alone.
  assert.equal(press('f', window, { ctrlKey: true, metaKey: true }), true)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(input(), null)

  press('f', window, { ctrlKey: true })
  await until('the search', input)
  assert.equal(document.activeElement, input())
  type('otter')
  await says('1 of 3')
  assert.deepEqual(current(), ['About otters'])
  assert.equal(highlights.get('find')!.size, 2)
  press('Enter', input()!)
  await says('2 of 3')
  type('otters')
  await says('2 of 2')
  assert.deepEqual(current(), [' is no cat. Otters swim.'], 'goes on from where it was')
  press('Enter', input()!)
  await says('1 of 2')
  press('Enter', input()!, { shiftKey: true })
  await says('2 of 2')

  // More of it while the search is open.
  document.querySelector('.answer p')!.append(' And otters float.')
  await says('2 of 3')
  type('zebra')
  await says('No results')
  press('Escape', input()!)
  await until('it to close', () => !input())
  assert.equal(highlights.get('find')!.size, 0)
  assert.equal(document.activeElement, document.querySelector('.composer textarea'))

  // What is selected is what to look for, from there on.
  const last = [...document.querySelector('.answer p')!.childNodes].find((node) => node.textContent!.includes('And otters'))!
  window.getSelection()!.setBaseAndExtent(last, 5, last, 11)
  press('f', window, { ctrlKey: true })
  await says('3 of 3')
  assert.equal(input()!.value, 'otters')
  store.startNewChat()
  await until('it to go with the chat', () => !input())
})

test('a part of the screen can be attached for models that see pictures', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  server.models = [{ id: 'plain', name: 'Plain' }, { id: 'blind', name: 'Blind', info: { meta: { capabilities: { vision: false } } } }]
  await store.loadModels()
  store.startNewChat()
  const button = () => document.querySelector<HTMLButtonElement>('[aria-label="Capture the screen"]')
  store.chooseModel('blind')
  await until('the button to go', () => !button())
  store.chooseModel('plain')
  await until('the button', button)

  const { app } = window as unknown as { app: Record<string, unknown> }
  const uploaded: unknown[][] = []
  app.upload = async (name: string, type: string, bytes: ArrayBuffer) => {
    uploaded.push([name, type, [...new Uint8Array(bytes)]])
    return { ok: true, data: { id: 'shot', filename: name } }
  }
  let choose = (_: unknown): void => {}
  app.captureScreen = () => new Promise((resolve) => { choose = resolve })
  click(button())
  await until('it to be busy', () => button()!.disabled)
  choose({ ok: true, data: null })
  await until('it to be ready again', () => !button()!.disabled)
  assert.deepEqual(texts('.composer .file'), [], 'nothing was chosen')
  click(button())
  await until('it to be busy', () => button()!.disabled)
  choose({ ok: true, data: new Uint8Array([1, 2, 3]) })
  const remove = () => document.querySelector<HTMLButtonElement>('.composer [aria-label^="Remove Screenshot"]')
  await until('the picture', remove)
  await until('its preview', () => document.querySelector('.composer .picture img')?.getAttribute('src')?.startsWith('data:image/png'))
  click(remove())
  await until('it to be gone', () => !remove())
  click(button())
  await until('it to be busy', () => button()!.disabled)
  choose({ ok: true, data: new Uint8Array([1, 2, 3]) })
  await until('the picture again', remove)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(uploaded.length, 0, 'it stays here until the message is sent')

  const upload = app.upload
  app.upload = async () => ({ ok: false, message: 'No room.' })
  const asked = server.asked.length
  click(document.querySelector('.send'))
  await until('the reason', () => text().includes('nothing was sent. No room.'))
  assert.ok(remove() && server.asked.length === asked)
  app.upload = upload
  await until('the button', () => !document.querySelector<HTMLButtonElement>('.send')!.disabled)
  click(document.querySelector('.send'))
  await until('the message', () => server.asked.length > asked)
  assert.equal(server.asked.at(-1).user_message.files[0].id, 'shot')
  assert.equal(uploaded.length, 1)
  assert.equal(remove(), null)
  assert.match(String(uploaded[0]![0]), /^Screenshot \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.png$/)
  assert.deepEqual(uploaded[0]!.slice(1), ['image/png', [1, 2, 3]])
  click(button())
  await until('it to be busy', () => button()!.disabled)
  choose({ ok: false, message: 'Allow Yavlo first.' })
  await until('the reason', () => text().includes('Allow Yavlo first.'))
  store.setUnsent(store.getState().current, { files: [] })
})

test('a quick question can move to the main window as soon as it is saved', async () => {
  const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
  // Here the app saves the chat itself, and the server takes its time.
  const app = bridgeTo(server, { version: '0.9.0' })
  const slowly = async (method: string, path: string, body?: unknown) => {
    if (method === 'POST' && path.startsWith('/api/v1/chats/')) await new Promise((resolve) => setTimeout(resolve, 50))
    return server.request(method, path, body)
  }
  Object.assign(window, { app: { ...app, request: slowly, onCommand: () => () => {} } })
  await store.start(true)
  const Movable = () => String(store.useStore((s) => store.canHandOver(store.currentChat(s), s)))
  const place = document.createElement('div')
  const root = createRoot(place)
  root.render(createElement(Movable))
  store.startNewChat()
  const { key } = store.currentChat(store.getState())
  await store.send(key, 'Is it saved?', [])
  const { id } = server.asked.at(-1)
  server.reply({ id, type: 'data', events: [{ choices: [{ delta: { content: 'Yes.' } }] }] })
  server.reply({ id, type: 'done' })
  await until('the chat to be saved', () => store.canHandOver(store.currentChat(store.getState()), store.getState()))
  // Something else redraws it a few seconds later anyway.
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(place.textContent, 'true')
  root.unmount()
})
