import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import type { ComponentType } from 'react'
import type { AppBridge } from '../src/shared/types.ts'
import { loader } from './lib/load.ts'
import { bridgeTo, FakeServer, until } from './lib/server.ts'

/** The same window as on a computer, the way an iPhone shows it. window.test.ts has what both have in common. */

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true })
const { window } = dom
Object.defineProperty(window.navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' })
for (const key of ['document', 'navigator', 'localStorage', 'HTMLElement', 'HTMLImageElement', 'Node', 'Event', 'CustomEvent', 'FormData', 'AbortController']) {
  Object.defineProperty(globalThis, key, { value: (window as any)[key], configurable: true })
}
/** What hears that something got longer. */
const observers = new Set<() => void>()
class ResizeObserver {
  tell: () => void
  constructor(tell: () => void) { this.tell = tell }
  observe(): void { observers.add(this.tell) }
  disconnect(): void { observers.delete(this.tell) }
}
Object.assign(globalThis, {
  window, ResizeObserver, innerWidth: 402, innerHeight: 874,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  getSelection: () => ({ isCollapsed: true }), getComputedStyle: window.getComputedStyle.bind(window),
  addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window),
  dispatchEvent: window.dispatchEvent.bind(window),
  requestAnimationFrame: window.requestAnimationFrame.bind(window), cancelAnimationFrame: window.cancelAnimationFrame.bind(window)
})
let scrolled = false
window.HTMLElement.prototype.scrollTo = () => { scrolled = true }
window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new window.Event('close')) }
Object.assign(window.Element.prototype, { animate: () => ({ finished: Promise.resolve() }) })

const { load, close } = await loader()
after(() => { dom.window.close(); return close() })
const { createRoot } = await import('react-dom/client')
const { createElement } = await import('react')

const server = new FakeServer()
const message = (id: string, parentId: string | null, role: string, extra: object = {}) =>
  ({ id, parentId, childrenIds: [], role, content: `text of ${id}`, model: 'plain', done: true, timestamp: 1_798_000_000, ...extra })
const addChat = (title: string, ...messages: ReturnType<typeof message>[]): string => {
  const id = server.addChat(title)
  server.chats.get(id)!.chat = { history: { currentId: messages.at(-1)!.id, messages: Object.fromEntries(messages.map((m) => [m.id, m])) } }
  return id
}
addChat('Dinner', message('q1', null, 'user'), message('a1', 'q1', 'assistant'))
const list = server.addArtifact('Packing list')
addChat('Trip', message('q2', null, 'user'), message('a2', 'q2', 'assistant', { content: '', output: [
  { type: 'function_call', call_id: 'c', name: 'manage_artifact', arguments: '{"method":"create"}' },
  { type: 'function_call_output', call_id: 'c', output: [{ type: 'input_text', text: JSON.stringify({ status: 'success', id: list.id, title: list.title }) }] }
] }))
Object.assign(window, { app: { ...bridgeTo(server, { features: { enable_artifacts: true } }), onCommand: () => () => {} } })
const { App } = await load<{ App: ComponentType }>('src/renderer/src/App.tsx')
const store = await load<typeof import('../src/renderer/src/lib/store.ts')>('src/renderer/src/lib/store.ts')
const find = (selector: string, text = ''): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>(selector)].find((e) => e.textContent!.includes(text))
  assert.ok(found, `${selector} ${text}`)
  return found
}
const press = (selector: string, text = ''): void => { find(selector, text).dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })) }
const names = (selector: string): (string | null)[] => [...document.querySelectorAll(selector)].map((e) => e.getAttribute('aria-label') ?? e.textContent!.trim())
const listIsOpen = (): boolean => !find('.workspace').classList.contains('no-sidebar')

// Someone who knows where to tap does so as soon as there is anything, before the server has said a word.
const firstSeen = new Promise<(string | null)[]>((resolve) => {
  const look = new window.MutationObserver(() => {
    const show = document.querySelector<HTMLElement>('[aria-label="Show sidebar"]')
    if (!show) return
    look.disconnect()
    resolve([find('.model-picker').textContent, find('.chat-list').textContent, ...names('.spin')])
    show.click()
  })
  look.observe(document, { childList: true, subtree: true })
})
const { request } = window.app as AppBridge
Object.assign(window.app, { request: (...asked: Parameters<typeof request>) => firstSeen.then(() => request(...asked)) })
createRoot(document.getElementById('root')!).render(createElement(App))
await store.start()
await until('the list of chats', () => document.querySelectorAll('.sidebar .chat-title').length >= 2)
await wait(50) // React hears of touches a moment after it has drawn all this.

/** A finger that comes down on something and goes some way, in so many milliseconds. It may rest there before it leaves. */
async function pull(target: Element, x: number, y: number, from = 200, took = 50, rested = 0): Promise<void> {
  const send = (type: string, share: number, at = took * share): void => {
    const touch = { identifier: 1, clientX: from + x * share, clientY: 400 + y * share }
    const event = Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), { touches: type === 'touchend' ? [] : [touch], changedTouches: [touch] })
    target.dispatchEvent(Object.defineProperty(event, 'timeStamp', { value: at }))
  }
  send('touchstart', 0)
  for (let step = 1; step <= 10; step++) { await wait(3); send('touchmove', step / 10) }
  send('touchend', 1, took + rested)
}

test('a tap counts from the first moment on, and nothing is said to be missing by then', async () => {
  assert.deepEqual(await firstSeen, ['Loading…', '', 'Loading your chats'])
  assert.ok(listIsOpen())
  press('[aria-label="Hide sidebar"]')
  await until('the list to go', () => !listIsOpen())
})

test('a finger pulls the list of chats in and out, and picking a chat puts it away', async () => {
  assert.equal(listIsOpen(), false)
  assert.ok(find('.sidebar').hasAttribute('inert'), 'nobody can get into a list that is out of sight')
  await pull(find('main'), 150, 10)
  await until('the list', listIsOpen)
  assert.ok(find('main').hasAttribute('inert') && !find('.sidebar').hasAttribute('inert'))
  await pull(find('.sidebar'), -150, 10)
  await until('it to go', () => !listIsOpen())

  await pull(find('main'), 10, 150)
  await wait(20)
  assert.equal(listIsOpen(), false, 'up and down is for scrolling')
  press('[aria-label="Show sidebar"]')
  await until('the list', listIsOpen)
  press('.chat-title', 'Dinner')
  await until('the chat', () => !listIsOpen() && document.querySelector('main')!.textContent!.includes('text of a1'))
})

test('a finger has to go some way, or be fast', async () => {
  Object.defineProperty(find('.sidebar'), 'offsetWidth', { value: 320, configurable: true })
  const comes = async (...how: [x: number, took: number, rested?: number]): Promise<boolean> => {
    await pull(find('main'), how[0], 0, 200, how[1], how[2])
    await wait(20)
    if (!listIsOpen()) return false
    press('[aria-label="Hide sidebar"]')
    await until('the list to go', () => !listIsOpen())
    return true
  }
  assert.equal(await comes(200, 400, 200), true)
  assert.equal(await comes(80, 100), true, 'a flick')
  assert.equal(await comes(80, 200), true, 'a gentle one')
  assert.equal(await comes(80, 800), false, 'slow and short')
  assert.equal(await comes(80, 100, 200), false, 'it thought better of it')
  delete (find('.sidebar') as { offsetWidth?: number }).offsetWidth
})

test('a finger still counts when the words under it are replaced, as in a reply that is being written', async () => {
  const pullWords = async (x: number, meanwhile = (): void => {}): Promise<void> => {
    const words = find('.message .markdown p')
    const pulling = pull(words, x, 0)
    await wait(8)
    words.parentElement!.innerHTML = words.parentElement!.innerHTML
    assert.ok(!words.isConnected)
    meanwhile()
    await pulling
  }
  await pullWords(150)
  await until('the list', listIsOpen)
  press('[aria-label="Hide sidebar"]')
  await until('it to go', () => !listIsOpen())

  const follows = (): boolean => { scrolled = false; for (const tell of observers) tell(); return scrolled }
  await until('the chat to go along with a reply', follows)
  await pullWords(0, () => assert.ok(!follows(), 'not under a finger'))
  await until('it to go along again', follows)
})

test('nothing brings up the keyboard by itself', async () => {
  assert.equal(document.activeElement, document.body)
  press('main [aria-label="New chat"]')
  await until('a new chat', () => !document.querySelector('.message'))
  dispatchEvent(new Event('models:open'))
  await until('the models', () => document.querySelector('dialog.models'))
  assert.equal(document.activeElement, document.body)
  press('dialog.models [aria-label="Close"]')
  await until('it to close', () => !document.querySelector('dialog'))
})

test('settings have only what a phone has, and go away when they are pulled down', async () => {
  press('[aria-label="Show sidebar"]')
  press('.account')
  await until('the settings', () => document.querySelector('dialog.settings'))
  const text = find('dialog.settings').textContent!
  for (const own of ['Match iOS', 'Send with the return key', 'Only while you use another app.', 'Version 1']) assert.ok(text.includes(own), own)
  for (const other of ['Windows', 'macOS', 'Update', 'hortcut', 'menu bar', 'notification area', 'Ctrl', '⌘']) assert.ok(!text.includes(other), other)
  assert.ok(find('dialog.settings').classList.contains('sheet'))
  await pull(find('dialog.settings h2'), 0, -150)
  await wait(20)
  assert.ok(document.querySelector('dialog.settings'), 'not upwards')
  await pull(find('dialog.settings h2'), 0, 150)
  await until('them to go', () => !document.querySelector('dialog'))
})

test('the open chat has a menu, which a tap beside it only closes', async () => {
  press('.chat-title', 'Dinner')
  await until('the chat', () => document.querySelector('.message') && !listIsOpen())
  press('main .chat-menu > button')
  await until('the menu', () => document.querySelector('main .menu'))
  assert.deepEqual(names('main .menu button').slice(0, 3), ['Find in this chat', 'Pin', 'Rename'])
  press('main .shade')
  await until('it to close', () => !document.querySelector('.menu'))

  press('main .chat-menu > button')
  await until('the menu', () => document.querySelector('main .menu'))
  press('main .menu button', 'Rename')
  await until('the question', () => document.querySelector('dialog input'))
  const input = document.querySelector<HTMLInputElement>('dialog input')!
  assert.equal(input.value, 'Dinner')
  input.value = 'Supper'
  input.form!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))
  await until('the new name', () => [...server.chats.values()].some((chat) => chat.title === 'Supper') && names('.chat-title').includes('Supper'))
  document.querySelector<HTMLDialogElement>('dialog')?.close()
})

test('what someone is about to type into stays in sight above the keyboard', async () => {
  const shown: Element[] = []
  window.Element.prototype.scrollIntoView = function () { shown.push(this) }
  dispatchEvent(new Event('resize'))
  assert.deepEqual(shown, [])
  press('main [aria-label="Edit message"]')
  await until('the box', () => document.activeElement?.matches('.edit textarea'))
  const box = document.activeElement as HTMLTextAreaElement
  assert.equal(box.value.slice(0, box.selectionStart), 'text of q1', 'the cursor is at the end')
  dispatchEvent(new Event('resize'))
  assert.deepEqual(shown, [box])
  press('.edit button', 'Cancel')
  await until('the message', () => !document.querySelector('.edit'))
})

test('an address that did not answer is tried again when someone comes back', async () => {
  const { state } = window.app as AppBridge
  const signedIn = await state()
  let isHome = false
  const tried: string[] = []
  Object.assign(window.app, {
    state: async () => (isHome ? signedIn : { ...signedIn, server: null, user: null, problem: 'Nothing is answering.' }),
    connect: async (url: string) => {
      tried.push(url)
      return isHome ? { status: 'ok', server: signedIn.server, user: signedIn.user } : { status: 'error', message: 'Still nothing.' }
    }
  })
  const comeBack = (): void => { dispatchEvent(new Event('focus')) }
  await store.start()
  await until('the address', () => document.querySelector('.sign-in .error')?.textContent === 'Nothing is answering.')
  await wait(20)
  comeBack()
  await until('the answer', () => document.querySelector('.sign-in .error')?.textContent === 'Still nothing.')
  await wait(20)
  isHome = true
  comeBack()
  await until('the chats', () => document.querySelector('.workspace'))
  assert.deepEqual(tried, ['http://server', 'http://server'])
  comeBack()
  assert.equal(tried.length, 2)
  Object.assign(window.app, { state })
})

test('an artifact covers the chat, with everything about it in one menu', async () => {
  press('[aria-label="Show sidebar"]')
  press('.chat-title', 'Trip')
  await until('the card', () => document.querySelector('.artifact-card'))
  press('.artifact-card')
  await until('the page', () => document.querySelector('.workspace.covered .artifact-page') && server.artifactView.placed)
  assert.deepEqual(names('.artifact .top button'), ['Back to chat', 'More about this artifact'])
  press('.artifact .chat-menu > button')
  await until('the menu', () => document.querySelector('.artifact .menu'))
  assert.deepEqual(names('.artifact .menu button'), ['Refresh', 'Permissions', 'Print…', 'Save as PDF…', 'Open in browser'])
  press('.artifact .shade')
  await until('it to close', () => !document.querySelector('.menu'))

  // A finger there is for the artifact.
  await pull(find('.artifact .top'), 150, 0)
  await wait(20)
  assert.equal(listIsOpen(), false)
  press('[aria-label="Back to chat"]')
  await until('the chat', () => !document.querySelector('.artifact'))
  assert.equal(server.artifactView.shown, null)

  // From the edge of the screen it goes back. The artifact's own page moves along.
  press('.artifact-card')
  await until('the page', () => document.querySelector('.artifact-page') && server.artifactView.shown)
  server.artifactView.placed = null
  const moving = pull(find('.artifact'), 150, 0, 10)
  await until('the pull', () => document.querySelector('.workspace.pulled'))
  assert.ok(server.artifactView.placed)
  await moving
  await until('the chat', () => !document.querySelector('.artifact'))
  assert.deepEqual([listIsOpen(), document.querySelector('.pulled'), server.artifactView.shown], [false, null, null])
})

test('someone who comes back after iOS ended the app goes on where they were', async () => {
  const startAgain = async (): Promise<typeof store> => {
    const next: typeof store = await import(new URL(`../src/renderer/src/lib/store.ts?${crypto.randomUUID()}`, import.meta.url).href)
    document.hasFocus = () => false
    dispatchEvent(new Event('blur'))
    document.hasFocus = () => true
    await next.start()
    return next
  }
  const seen = ({ getState, currentChat, unsentIn }: typeof store): unknown[] => {
    const chat = currentChat(getState())
    const { text, files } = unsentIn(chat.key, getState())
    return [chat.title, text, files.map(({ name, image, ready }) => [name, image, ready?.id]), getState().artifact?.title]
  }
  const file = (id: string, name: string, type: string, url?: string) => ({ key: id, name, image: type === 'image', ready: { type, id, name, url } })

  press('.chat-title', 'Trip')
  await until('the chat', () => document.querySelector('.artifact-card'))
  store.setUnsent(store.getState().current, { text: 'Not yet', files: [
    file('1', 'Tickets.pdf', 'file'), { ...file('2', 'Map.png', 'image'), ready: null }, file('3', 'Here.png', 'image', 'data:image/png;base64,AA==')
  ] })
  await store.openArtifact(list.id, list.title)
  let now = await startAgain()
  await until('the chat', () => !now.currentChat(now.getState()).loading)
  assert.deepEqual(seen(now), ['Trip', 'Not yet', [['Tickets.pdf', false, '1']], 'Packing list'])
  assert.equal(now.currentChat(now.getState()).history.currentId, 'a2')
  assert.equal(localStorage.getItem('in-view'), null, 'not for a page that stopped in front of someone')

  now.startNewChat()
  now.setUnsent(now.getState().current, { text: 'A new one' })
  now = await startAgain()
  assert.deepEqual(seen(now), ['New chat', 'A new one', [], undefined])

  now.startNewChat(true)
  now.setUnsent(now.getState().current, { text: 'Just between us' })
  now = await startAgain()
  assert.deepEqual(seen(now), ['New chat', '', [], undefined])

  now.setUnsent(now.getState().current, { text: 'Goodbye' })
  Object.assign(window.app, { signOut: async () => {} })
  await now.signOut()
  now = await startAgain()
  assert.deepEqual(seen(now), ['New chat', '', [], undefined])
})
