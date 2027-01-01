import { randomUUID } from 'node:crypto'
import { registerHooks } from 'node:module'
import type { Site } from '../../src/shared/artifacts.ts'
import type { AppBridge, ArtifactNews, ChatEvent, HandOver, Live, Reply } from '../../src/shared/types.ts'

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
  created_at: number
  updated_at: number
  folder_id: string | null
  chat: any
  todos?: object[]
}

export interface SavedFolder {
  id: string
  name: string
  user_id: string
  parent_id: string | null
  is_expanded: boolean
  write_access: boolean
  machine_id?: string | null
  directory?: string | null
}

export interface SavedArtifact {
  id: string
  title: string
  data: { files: object[]; tools: string[] }
  tools: { name: string; read_only: boolean }[]
  state: Record<string, unknown>
  write_access: boolean
  user: { id: string; name: string }
  /** In nanoseconds, unlike those of chats. */
  created_at: number
  updated_at: number
}

class Refusal extends Error {
  readonly status: number
  constructor(status: number, detail: string) { super(detail); this.status = status }
}

export class FakeServer {
  chats = new Map<string, SavedChat>()
  folders = new Map<string, SavedFolder>()
  artifacts = new Map<string, SavedArtifact>()
  /** What the window sent to the view that shows an artifact, and a way to be that view. */
  artifactView = { key: '', shown: null as string | null, told: [] as any[], placed: null as unknown, external: [] as string[], pointedAt: [] as [string, string][], sites: [] as Site[], chosen: [] as unknown[], emit: (_news: ArtifactNews): void => {} }
  /** Whether folders are on, and allowed. */
  foldersOn = true
  models: any[] = [{ id: 'plain', name: 'Plain' }]
  /** What GET /api/v1/machines/ lists. */
  machines: { id: string; name: string }[] = []
  /** By machine, the agents that answer on it. A machine that is off has none. */
  agents: Record<string, any[]> = {}
  /** By chat, the folder on its machine that it is in. Without one it is in the machine's own. */
  directories = new Map<string, string>()
  /** Where each reply of an agent was written. */
  ran: { chat: string; machine: string; directory: string }[] = []
  settings: any = { ui: {} }
  /** GET /api/config, as an administrator can change it while the app is open. */
  config: any = { name: 'Test', version: '0.14.3', features: {} }
  user: any = { id: 'me', name: 'Me', email: '', role: 'user' }
  tools: any[] = []
  skills: any[] = []
  /** Every request, as "METHOD /path". */
  log: string[] = []
  /** What was sent to /api/chat/completions. */
  asked: any[] = []
  /** Refuses requests that start with this, such as "POST /api/v1/users". */
  broken: { request: string; status: number; message: string } | null = null
  /** Whether replies finish at once, or wait for `finish`. */
  instant = true
  /** As before 0.13, any change moves a chat to the top of the list. */
  alwaysMoves = false
  /** Holds up answers to requests that start with this until it is taken away. */
  slow = ''
  private clock = 1_798_000_000
  emit: (live: Live) => void = () => {}
  /** What the small window gave to the main one, and a way to give something to this one. */
  handedOver: HandOver[] = []
  handOver: (chat: HandOver) => void = () => {}
  /** What the window said to questions from live events. Without a value, that it isn't for it. */
  answers: unknown[][] = []
  /** For older servers: what comes back from the model. */
  reply: (event: ChatEvent) => void = () => {}

  addChat(title: string, extra: Partial<SavedChat> = {}): string {
    const id = randomUUID()
    this.chats.set(id, { id, title, pinned: false, folder_id: null, created_at: ++this.clock, updated_at: this.clock, chat: { history: { currentId: null, messages: {} } }, ...extra })
    return id
  }

  addFolder(name: string, extra: Partial<SavedFolder> = {}): string {
    const id = randomUUID()
    this.folders.set(id, { id, name, user_id: 'me', parent_id: null, is_expanded: false, write_access: true, ...extra })
    return id
  }

  addArtifact(title: string, extra: Partial<SavedArtifact> = {}): SavedArtifact {
    const tools = extra.tools ?? []
    const user = extra.user ?? { id: 'me', name: 'Me' }
    const now = ++this.clock * 1e9
    const artifact = {
      created_at: now, updated_at: now, user_id: user.id, id: randomUUID(), title, state: {}, write_access: true, user, tools,
      data: { files: [{ path: 'index.html', size: 1 }], tools: tools.map((tool) => tool.name) }, ...extra
    }
    this.artifacts.set(artifact.id, artifact)
    return artifact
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
      if (this.slow && `${method} ${path}`.startsWith(this.slow)) await until('the slow request', () => !this.slow)
      const url = new URL(path, 'http://server')
      const data = this.answer(method, url.pathname, url.searchParams, body === undefined ? undefined : structuredClone(body))
      return { ok: true, data: structuredClone(data) }
    } catch (e) {
      if (e instanceof Refusal) return { ok: false, status: e.status, message: e.message }
      throw e
    }
  }

  private answer(method: string, path: string, query: URLSearchParams, body: any): unknown {
    switch (`${method} ${path}`) {
      // main.py: a machine that doesn't answer adds nothing, and is no error.
      case 'GET /api/models': return { data: [...this.models, ...this.agents[query.get('machine_id') ?? ''] ?? []] }
      case 'GET /api/v1/machines/': return this.machines
      case 'GET /api/config': return this.config
      case 'GET /api/v1/auths/': return this.user
      // routers/tools.py: leaves out tools that are switched off or that this person can't use, but not skills.
      case 'GET /api/v1/tools/': return this.tools
      case 'GET /api/v1/skills/': return this.skills
      case 'GET /api/v1/users/user/settings': return this.settings
      case 'POST /api/v1/users/user/settings/update':
        // models/users.py: replaces each part of `ui` that is sent, without merging it.
        this.settings = { ...this.settings, ui: { ...this.settings?.ui, ...body.ui } }
        return this.settings
      case 'POST /api/chat/completions': return this.complete(body)
      case 'POST /api/v1/chats/new':
        this.mustWrite(body.folder_id)
        this.mustFit(body.folder_id, body.chat.machine_id)
        return this.chats.get(this.addChat(body.chat.title, { chat: body.chat, folder_id: body.folder_id ?? null }))
      case 'GET /api/v1/chats/pinned': return this.list((chat) => chat.pinned)
      case 'GET /api/v1/chats/':
        // models/chats.py: leaves out pinned chats, and ones in folders unless told otherwise.
        return this.page(this.list((chat) => (!chat.pinned || query.get('include_pinned') === 'true') && (query.get('include_folders') === 'true' || !chat.folder_id)), query, 60)
      case 'GET /api/v1/chats/search':
        return this.search(query.get('text')!)
    }
    // routers/machines.py: passed on to the machine, which keeps a folder for each chat.
    const [, machine = '', at = ''] = /^\/api\/v1\/machines\/([^/]+)\/chats\/([^/]+)\/files\/cwd$/.exec(path) ?? []
    if (method === 'POST' && machine) {
      if (!this.agents[decodeURIComponent(machine)]) throw new Refusal(502, 'The machine is off')
      this.directories.set(at, body.path)
      return { cwd: body.path }
    }
    if (path.startsWith('/api/v1/artifacts/')) return this.answerArtifacts(method, path.slice('/api/v1/artifacts/'.length), query, body)
    if (path.startsWith('/api/v1/folders/')) return this.answerFolders(method, path.slice('/api/v1/folders/'.length), query, body)
    const inFolder = /^\/api\/v1\/chats\/folder\/([^/]+)\/list$/.exec(path)?.[1]
    // Ten at a time, pinned ones included.
    if (method === 'GET' && inFolder) return this.page(this.list((chat) => chat.folder_id === inFolder), query, 10)
    const [, chatId = '', messageId = ''] = /^\/api\/v1\/chats\/([^/]+)\/messages\/([^/]+)\/resolve$/.exec(path) ?? []
    if (method === 'POST' && messageId) return this.resolve(chatId, messageId, body)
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
    if (method === 'POST' && action === 'folder') { this.mustWrite(body.folder_id); chat.folder_id = body.folder_id; return chat }
    if (method === 'POST' && !action) {
      // models/chats.py: replaces each part of the chat that is sent, except that messages are merged. Only those
      // move the chat up the list; older versions (0.9) move it whatever is sent.
      const { history, ...rest } = body.chat
      Object.assign(chat.chat, rest)
      if (history) chat.chat.history = { currentId: history.currentId, messages: { ...chat.chat.history.messages, ...history.messages } }
      if (body.chat.title) chat.title = body.chat.title
      if (history || body.chat.messages || this.alwaysMoves) chat.updated_at = ++this.clock
      return chat
    }
    throw new Refusal(404, `Not in the test server: ${method} ${path}`)
  }

  private mustWrite(folderId: string | null | undefined): void {
    if (folderId && !this.folders.get(folderId)?.write_access) throw new Refusal(404, "We could not find what you're looking for :/")
  }

  /** utils/machines: a folder that is set to a machine takes no chats on another. */
  private mustFit(folderId: string | null | undefined, machine: string | null | undefined): void {
    const own = this.folders.get(folderId ?? '')?.machine_id
    if (own && machine && own !== machine) throw new Refusal(409, 'Chats in this folder run on its machine')
  }

  /** models/chats.py: "folder:" and "pinned:" narrow it down. Any folder with the name counts, wherever it is, and more than one adds up. */
  private search(text: string): object[] {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean)
    const named = words.filter((word) => word.startsWith('folder:')).map((word) => word.slice('folder:'.length))
    const inside = new Set([...this.folders.values()].filter((f) => named.includes(f.name.toLowerCase())).map((f) => f.id))
    for (const id of inside) for (const f of this.folders.values()) if (f.parent_id === id) inside.add(f.id)
    const wanted = words.filter((word) => !/^(folder|pinned):/.test(word)).join(' ')
    return this.list((chat) => chat.title.toLowerCase().includes(wanted) && (!named.length || inside.has(chat.folder_id!)) &&
      (!words.includes('pinned:true') || chat.pinned))
  }

  /** utils/tool_approval.py, for what an agent asks. The agent looks for the answer in the saved chat. */
  private resolve(chatId: string, messageId: string, body: any): object {
    const reply = this.chats.get(chatId)?.chat.history.messages[messageId]
    const call = reply?.output?.find((item: any) => item.type === 'function_call' && item.call_id === body.call_id)
    if (!call) throw new Refusal(404, 'Tool call not found.')
    if (reply.done || call.status !== 'pending' || call.agent_resolution) throw new Refusal(409, 'Agent request is no longer pending')
    if ((body.action === 'answer') !== (call.name === 'ask_user') && body.action !== 'reject') throw new Refusal(400, 'Invalid response for this agent request')
    Object.assign(call, { agent_resolution: body, status: 'queued' })
    return { status: true, chat_id: chatId, message_id: messageId, run_ids: [] }
  }

  /** As in routers/artifacts.py. */
  private answerArtifacts(method: string, path: string, query: URLSearchParams, body: any): unknown {
    const [id = '', ...action] = path.split('/')
    if (id === 'search') {
      const items = [...this.artifacts.values()].filter((a) => a.title.toLowerCase().includes(query.get('query')!.toLowerCase()))
      return { items: this.page(items, query, 60), total: items.length }
    }
    const artifact = this.artifacts.get(id)
    if (!artifact) throw new Refusal(404, "We could not find what you're looking for :/")
    switch (`${method} ${action.join('/')}`) {
      case 'GET ': return artifact
      case 'DELETE delete':
        if (this.user.role !== 'admin' && artifact.user.id !== 'me') throw new Refusal(403, 'You do not have permission to access this resource.')
        return this.artifacts.delete(id)
      case 'POST view': return { path: `/api/v1/artifacts/view/token-${id}/`, closed: !!artifact.tools.length, tools: artifact.tools, state: artifact.state }
      case 'GET state': return artifact.state
      case 'POST state/update':
        if (!artifact.write_access) throw new Refusal(403, 'You do not have permission to access this resource.')
        for (const [key, value] of Object.entries(body.changes)) if (value === null) delete artifact.state[key]; else artifact.state[key] = value
        return true
      case 'POST call': return { result: { called: body.name, with: body.arguments } }
    }
    throw new Refusal(404, `Not in the test server: ${method} artifacts/${path}`)
  }

  /** As in routers/folders.py. */
  private answerFolders(method: string, path: string, query: URLSearchParams, body: any): unknown {
    if (!this.foldersOn) throw new Refusal(403, 'You do not have permission to access this resource.')
    if (method === 'GET' && !path) return [...this.folders.values()]
    if (method === 'POST' && !path) {
      if ([...this.folders.values()].some((f) => !f.parent_id && f.user_id === 'me' && f.name.toLowerCase() === body.name.toLowerCase())) throw new Refusal(400, 'Folder already exists')
      return this.folders.get(this.addFolder(body.name))
    }
    const [id = '', ...action] = path.split('/')
    const folder = this.folders.get(id)
    if (!folder) throw new Refusal(404, "We could not find what you're looking for :/")
    if (method === 'POST' && action.join('/') === 'update') {
      const { machine_id = folder.machine_id, working_directory = folder.directory } = body.data ?? {}
      return Object.assign(folder, { name: body.name ?? folder.name, machine_id, directory: working_directory })
    }
    // Someone else's folder comes back as it was, without an error.
    if (method === 'POST' && action.join('/') === 'update/expanded') return folder.user_id === 'me' ? Object.assign(folder, { is_expanded: body.is_expanded }) : folder
    if (method === 'DELETE' && !action.length) {
      const gone = new Set([id])
      for (const inner of gone) for (const f of this.folders.values()) if (f.parent_id === inner) gone.add(f.id)
      for (const chat of [...this.chats.values()].filter((c) => gone.has(c.folder_id!))) {
        // The chats go too unless told otherwise.
        if (query.get('delete_contents') !== 'false') this.chats.delete(chat.id)
        else chat.folder_id = null
      }
      for (const each of gone) this.folders.delete(each)
      return true
    }
    throw new Refusal(404, `Not in the test server: ${method} folders/${path}`)
  }

  private list(which: (chat: SavedChat) => boolean): object[] {
    return [...this.chats.values()].filter(which).sort((a, b) => b.updated_at - a.updated_at)
      .map(({ id, title, created_at, updated_at }) => ({ id, title, created_at, updated_at }))
  }

  private page(items: object[], query: URLSearchParams, size: number): object[] {
    const page = Number(query.get('page') ?? 1)
    return items.slice((page - 1) * size, page * size)
  }

  private complete(body: any): object {
    // main.py: a folder that isn't there is refused before the chat is made.
    const isNew = !body.chat_id && body.parent_id === null
    const folder = this.folders.get(body.folder_id)
    if (!body.chat_id) this.mustFit(body.folder_id, body.machine_id)
    const agent = String(body.model).startsWith('agent:')
    if (agent && !this.agents[body.machine_id]?.some((m) => m.id === body.model)) throw new Refusal(400, 'Agent model is unavailable on the selected machine')
    if (!body.chat_id) this.mustWrite(body.folder_id)
    this.asked.push(body)
    const { models } = body.user_message
    const id = body.chat_id ?? this.addChat('New Chat', { folder_id: body.folder_id ?? null })
    if (isNew && body.machine_id) {
      // `machine_cwd` counts for a new chat only, and the folder's own comes first.
      const directory = (folder?.machine_id === body.machine_id && folder?.directory) || body.machine_cwd
      Object.assign(this.chats.get(id)!.chat, { machine_id: body.machine_id, working_directory: directory ?? '' })
      if (directory) this.directories.set(id, directory)
    }
    if (agent) this.ran.push({ chat: id, machine: body.machine_id, directory: this.directories.get(id) ?? '/home/user' })
    const { messages } = this.chats.get(id)!.chat.history
    const question = body.user_message
    messages[question.id] = { ...question, childrenIds: [...(messages[question.id]?.childrenIds ?? []), body.id] }
    messages[body.id] = { id: body.id, parentId: question.id, childrenIds: [], role: 'assistant', content: '', done: false, model: body.model, timestamp: 1,
      // Agents disappear along with their machine, so only their names are saved.
      ...(agent ? { modelName: this.agents[body.machine_id]!.find((m) => m.id === body.model).name } : {}) }
    this.chats.get(id)!.chat.history.currentId = body.id
    this.chats.get(id)!.chat.models = models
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

/** What the main process gives the window, for someone who is signed in to a server. */
export function bridgeTo(server: FakeServer, { features = {}, user = {}, version = '0.14.3', live = 'live' as string | null } = {}): Partial<AppBridge> {
  const view = server.artifactView
  server.config = { ...server.config, version, features: { ...server.config.features, ...features } }
  Object.assign(server.user, user)
  return {
    state: async () => structuredClone({
      version: '1', platform: 'win32', serverUrl: 'http://server', problem: null, updates: { state: 'idle' as const }, liveId: live,
      server: { url: 'http://server', config: server.config },
      user: server.user,
      settings: {
        theme: 'system' as const, textSize: 'medium' as const, sendWithEnter: true, instructions: '', temperature: null, defaultModel: '',
        closeToTray: false, openAtLogin: false, hotkey: '', quickHotkey: '', notifyWhenDone: false, autoUpdate: false
      }
    }),
    request: server.request,
    openArtifact: async (key, id) => {
      const reply = await server.request('POST', `/api/v1/artifacts/${id}/view`, { origin: 'http://server' })
      if (!reply.ok) return reply
      Object.assign(view, { key, shown: id })
      return { ok: true, data: { ...reply.data, sites: structuredClone(view.sites) } }
    },
    chooseSites: async (_key, sites, choice) => { view.chosen.push([sites, choice]) },
    placeArtifact: (place) => { view.placed = place },
    pictureArtifact: async () => null,
    tellArtifact: (_key, page, message) => { view.told.push({ page, ...structuredClone(message) }) },
    closeArtifact: () => { view.shown = null },
    onArtifact: (handler) => { view.emit = handler; return () => {} },
    pointAtImage: (address, name) => { view.pointedAt.push([address, name]) },
    openExternal: (url) => { view.external.push(url) },
    // Older servers leave it to the app to ask the model and save the reply.
    onChat: (handler) => { server.reply = handler; return () => {} },
    startChat: (id, body) => { server.asked.push({ ...body as object, id }) },
    onUpdates: () => () => {}, onSignedOut: () => () => {}, onSettings: () => () => {},
    onHandOver: (handler) => { server.handOver = handler; return () => {} },
    handOver: (chat) => { server.handedOver.push(structuredClone(chat)) },
    answerLive: (ack, value) => { server.answers.push([ack, value]) },
    declineLive: (ack) => { server.answers.push([ack]) },
    onLive: (handler) => { server.emit = handler; return () => {} }
  }
}

/** Signs a fresh copy of the app in to a server. */
export async function signIn(server: FakeServer, { quick = false, ...options }: Parameters<typeof bridgeTo>[1] & { quick?: boolean } = {}): Promise<Store> {
  Object.assign(globalThis, { window: { app: bridgeTo(server, options) }, document: { hasFocus: () => true } })
  // The store keeps its state in the module, so every test gets its own.
  const store: Store = await import(new URL(`../../src/renderer/src/lib/store.ts?${++copies}`, import.meta.url).href)
  await store.start(quick)
  return store
}

export async function until(what: string, check: () => unknown): Promise<void> {
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 10))) if (check()) return
  throw new Error(`Gave up waiting for ${what}`)
}
