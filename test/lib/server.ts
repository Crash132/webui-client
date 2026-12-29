import { randomUUID } from 'node:crypto'
import { registerHooks } from 'node:module'
import type { AppBridge, Live, Reply } from '../../src/shared/types.ts'

/**
 * Runs the app's store against a stand-in for Open WebUI 0.14.3 that lives in memory. Where the real server does
 * something that could catch the app out, this one does the same; the comments name the file it comes from.
 */

// The app's own code leaves out file extensions, which Vite fills in but Node doesn't.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (e) {
      if (!specifier.startsWith('.')) throw e
      return next(`${specifier}.ts`, context)
    }
  }
})

export interface SavedChat {
  id: string
  title: string
  pinned: boolean
  updated_at: number
  chat: any
}

class Refusal extends Error {
  readonly status: number
  constructor(status: number, detail: string) { super(detail); this.status = status }
}

export class FakeServer {
  chats = new Map<string, SavedChat>()
  models: any[] = [{ id: 'plain', name: 'Plain' }]
  settings: any = { ui: {} }
  /** Every request, as "METHOD /path". */
  log: string[] = []
  /** What was sent to /api/chat/completions. */
  asked: any[] = []
  /** Refuses requests that start with this, such as "POST /api/v1/users". */
  broken: { request: string; status: number; message: string } | null = null
  /** Whether replies finish at once, or wait for `finish`. */
  instant = true
  private clock = 1_798_000_000
  emit: (live: Live) => void = () => {}

  addChat(title: string, extra: Partial<SavedChat> = {}): string {
    const id = randomUUID()
    this.chats.set(id, { id, title, pinned: false, updated_at: ++this.clock, chat: { history: { currentId: null, messages: {} } }, ...extra })
    return id
  }

  /** Ends the reply that is being written in a chat. */
  finish(chatId: string, messageId: string, patch: object = { content: 'Done.' }): void {
    Object.assign(this.chats.get(chatId)!.chat.history.messages[messageId], { done: true, ...patch })
    this.emit({ events: [{ chat_id: chatId, message_id: messageId, data: 'error' in patch
      ? { type: 'chat:message:error', data: { error: patch.error, done: true } }
      : { type: 'chat:completion', data: { done: true } } }] })
  }

  request = async (method: string, path: string, body?: unknown): Promise<Reply<any>> => {
    this.log.push(`${method} ${path}`)
    try {
      if (this.broken && `${method} ${path}`.startsWith(this.broken.request)) throw new Refusal(this.broken.status, this.broken.message)
      const url = new URL(path, 'http://server')
      const data = this.answer(method, url.pathname, url.searchParams, body === undefined ? undefined : structuredClone(body))
      return { ok: true, data: structuredClone(data) }
    } catch (e) {
      if (e instanceof Refusal) return { ok: false, status: e.status, message: e.message }
      throw e
    }
  }

  protected answer(method: string, path: string, query: URLSearchParams, body: any): unknown {
    switch (`${method} ${path}`) {
      case 'GET /api/models': return { data: this.models }
      case 'GET /api/v1/users/user/settings': return this.settings
      case 'POST /api/v1/users/user/settings/update':
        // models/users.py: replaces each part of `ui` that is sent, without merging it.
        this.settings = { ...this.settings, ui: { ...this.settings?.ui, ...body.ui } }
        return this.settings
      case 'POST /api/chat/completions': return this.complete(body)
      case 'POST /api/v1/chats/new': return this.chats.get(this.addChat(body.chat.title, { chat: body.chat }))
      case 'GET /api/v1/chats/pinned': return this.list((chat) => chat.pinned)
      case 'GET /api/v1/chats/': return this.page(this.list((chat) => !chat.pinned), query, 60)
    }
    const [, id = '', action = ''] = /^\/api\/v1\/chats\/([^/]+)\/?(.*)$/.exec(path) ?? []
    const chat = this.chats.get(id)
    // routers/chats.py: a chat that isn't there is a 401.
    if (!chat) throw new Refusal(id ? 401 : 404, `Not in the test server: ${method} ${path}`)
    if (method === 'GET' && !action) return chat
    if (method === 'GET' && action === 'runs') {
      return { run_ids: Object.values<any>(chat.chat.history.messages).filter((m) => m.done === false).map((m) => m.id) }
    }
    if (method === 'DELETE' && !action) return this.chats.delete(id)
    if (method === 'POST' && action === 'pin') { chat.pinned = !chat.pinned; return chat }
    if (method === 'POST' && !action) { Object.assign(chat, body.chat.title ? { title: body.chat.title } : {}); return chat }
    throw new Refusal(404, `Not in the test server: ${method} ${path}`)
  }

  protected list(which: (chat: SavedChat) => boolean): object[] {
    return [...this.chats.values()].filter(which).sort((a, b) => b.updated_at - a.updated_at)
      .map(({ id, title, updated_at }) => ({ id, title, updated_at }))
  }

  protected page(items: object[], query: URLSearchParams, size: number): object[] {
    const page = Number(query.get('page') ?? 1)
    return items.slice((page - 1) * size, page * size)
  }

  protected startChat(_body: any): string { return this.addChat('New Chat') }

  private complete(body: any): object {
    this.asked.push(body)
    const id = body.chat_id ?? this.startChat(body)
    const { messages } = this.chats.get(id)!.chat.history
    const question = body.user_message
    messages[question.id] = { ...question, childrenIds: [...(messages[question.id]?.childrenIds ?? []), body.id] }
    messages[body.id] = { id: body.id, parentId: question.id, childrenIds: [], role: 'assistant', content: '', done: false, model: body.model, timestamp: 1 }
    this.chats.get(id)!.chat.history.currentId = body.id
    // utils/payload.py: found out only once the reply is under way, so the request itself succeeds.
    const controls = this.models.find((m) => m.id === body.model)?.info?.params?.model_controls ?? {}
    const gone = Object.entries(body.params.model_controls?.[body.model] ?? {})
      .find(([key, option]) => key in controls && !(String(option) in controls[key].options))
    if (gone) queueMicrotask(() => this.finish(id, body.id, { error: { content: `Model control ${gone[0]}: the selected option is no longer available.` } }))
    else if (this.instant) queueMicrotask(() => this.finish(id, body.id))
    return { status: true, run_ids: ['run'], chat_id: id }
  }
}

export type Store = typeof import('../../src/renderer/src/lib/store.ts')
let copies = 0

/** Signs a fresh copy of the app in to a server. */
export async function signIn(server: FakeServer, { features = {}, user = {}, version = '0.14.3' } = {}): Promise<Store> {
  const bridge: Partial<AppBridge> = {
    state: async () => structuredClone({
      version: '1', platform: 'win32', serverUrl: 'http://server', problem: null, updates: { state: 'idle' as const }, liveId: 'live',
      server: { url: 'http://server', config: { name: 'Test', version, features } },
      user: { id: 'me', name: 'Me', email: '', role: 'user', ...user },
      settings: {
        theme: 'system' as const, textSize: 'medium' as const, sendWithEnter: true, instructions: '', temperature: null, defaultModel: '',
        closeToTray: false, openAtLogin: false, hotkey: '', notifyWhenDone: false, autoUpdate: false
      }
    }),
    request: server.request,
    onChat: () => () => {}, onUpdates: () => () => {}, onSignedOut: () => () => {},
    onLive: (handler) => { server.emit = handler; return () => {} }
  }
  Object.assign(globalThis, { window: { app: bridge }, document: { hasFocus: () => true } })
  // The store keeps its state in the module, so every test gets its own.
  const store: Store = await import(new URL(`../../src/renderer/src/lib/store.ts?${++copies}`, import.meta.url).href)
  await store.start()
  return store
}

export async function until(what: string, check: () => unknown): Promise<void> {
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 10))) if (check()) return
  throw new Error(`Gave up waiting for ${what}`)
}
