import { useSyncExternalStore } from 'react'
import * as tree from '../../../shared/chat'
import type { Attachment, Draft, History, Message } from '../../../shared/chat'
import type { AppState, ChatEvent, Settings } from '../../../shared/types'

export interface Model {
  id: string
  name: string
  description: string
  /** Tools an administrator attached to this model. */
  tools: string[]
}

export interface ChatItem {
  id: string
  title: string
  updated_at: number
}

export interface OpenChat {
  /** Stable while the app runs; the server's ID arrives once the chat is first saved. */
  key: string
  id: string | null
  title: string
  model: string
  history: History
  temporary: boolean
  loading: boolean
  loadError: string | null
  saveError: string | null
  /** The reply being written, if any. */
  streaming: { messageId: string; draft: Draft; startedAt: number } | null
}

export interface State {
  phase: 'loading' | 'sign-in' | 'ready'
  app: AppState | null
  notice: string | null
  models: Model[]
  modelsError: string | null
  pinned: ChatItem[]
  chats: ChatItem[]
  moreChats: boolean
  chatsError: string | null
  current: string
  open: Record<string, OpenChat>
  webSearch: boolean
  toast: string | null
}

const PAGE = 60

const newChat = (model: string, temporary = false): OpenChat => ({
  key: crypto.randomUUID(), id: null, title: 'New chat', model, history: tree.emptyHistory(), temporary,
  loading: false, loadError: null, saveError: null, streaming: null
})

const first = newChat('')
let state: State = {
  phase: 'loading', app: null, notice: null, models: [], modelsError: null, pinned: [], chats: [], moreChats: false,
  chatsError: null, current: first.key, open: { [first.key]: first }, webSearch: false, toast: null
}

const listeners = new Set<() => void>()
const set = (patch: Partial<State>): void => {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}
const setChat = (key: string, patch: Partial<OpenChat>): void => {
  const chat = state.open[key]
  if (chat) set({ open: { ...state.open, [key]: { ...chat, ...patch } } })
}

export function useStore<T>(select: (state: State) => T): T {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener) }, () => select(state))
}
export const getState = (): State => state
export const currentChat = (s: State): OpenChat => s.open[s.current]!

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const reply = await window.app.request<T>(method, path, body)
  if (!reply.ok) throw new RequestError(reply.status, reply.message)
  return reply.data
}
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

let toastTimer: ReturnType<typeof setTimeout> | undefined
export function toast(text: string): void {
  clearTimeout(toastTimer)
  set({ toast: text })
  toastTimer = setTimeout(() => set({ toast: null }), 5000)
}

// ------------------------------------------------------------------ session

export async function start(): Promise<void> {
  window.app.onChat(receive)
  window.app.onSignedOut((notice) => leave(notice))
  window.app.onUpdates((updates) => { if (state.app) set({ app: { ...state.app, updates } }) })
  const app = await window.app.state()
  set({ app, phase: app.user ? 'ready' : 'sign-in', notice: app.problem })
  if (app.user) await enter()
}

/** Called once signed in. */
export async function signedIn(): Promise<void> {
  const app = await window.app.state()
  set({ app, phase: 'ready', notice: null })
  await enter()
}

async function enter(): Promise<void> {
  await Promise.all([loadModels(), refreshChats()])
}

function leave(notice: string | null): void {
  const blank = newChat('')
  set({
    phase: 'sign-in', notice, models: [], pinned: [], chats: [], current: blank.key, open: { [blank.key]: blank },
    app: state.app && { ...state.app, user: null }, webSearch: false
  })
}

export async function signOut(): Promise<void> {
  await window.app.signOut()
  leave(null)
}

export async function updateSettings(patch: Partial<Settings>): Promise<string | undefined> {
  const { settings, error } = await window.app.setSettings(patch)
  if (state.app) set({ app: { ...state.app, settings } })
  return error
}

export function canSearchWeb(s: State): boolean {
  const user = s.app?.user
  return !!s.app?.server?.config.features.enable_web_search &&
    (user?.role === 'admin' || user?.permissions?.features?.web_search !== false)
}
export const setWebSearch = (on: boolean): void => set({ webSearch: on })

// ------------------------------------------------------------------- models

export async function loadModels(): Promise<void> {
  try {
    const { data } = await api<{ data: any[] }>('GET', '/api/models')
    const models: Model[] = (data ?? [])
      .filter((m) => !m.info?.meta?.hidden)
      .map((m) => ({
        id: m.id,
        name: m.name || m.id,
        description: m.info?.meta?.description ?? '',
        tools: m.info?.meta?.toolIds ?? []
      }))
    set({ models, modelsError: null })
    const chat = currentChat(state)
    if (!models.some((m) => m.id === chat.model) && !chat.id) setChat(chat.key, { model: preferredModel() })
  } catch (e) {
    set({ modelsError: message(e) })
  }
}

function preferredModel(): string {
  const wanted = [state.app?.settings.defaultModel, ...(state.app?.server?.config.default_models ?? '').split(',')]
  return wanted.find((id) => id && state.models.some((m) => m.id === id.trim()))?.trim() ?? state.models[0]?.id ?? ''
}

export function chooseModel(id: string): void {
  setChat(state.current, { model: id })
}

// ----------------------------------------------------------------- the list

let listRequest = 0
export async function refreshChats(): Promise<void> {
  const request = ++listRequest
  const pages = Math.max(1, Math.ceil(state.chats.length / PAGE))
  try {
    const [pinned, ...loaded] = await Promise.all([
      api<ChatItem[]>('GET', '/api/v1/chats/pinned').catch(() => []),
      ...Array.from({ length: pages }, (_, i) => api<ChatItem[]>('GET', `/api/v1/chats/?page=${i + 1}&include_folders=true`))
    ])
    if (request !== listRequest) return
    set({ pinned: pinned!, chats: unique(loaded.flat()), moreChats: loaded.at(-1)!.length >= PAGE, chatsError: null })
  } catch (e) {
    if (request === listRequest) set({ chatsError: message(e) })
  }
}

const unique = (items: ChatItem[]): ChatItem[] => [...new Map(items.map((item) => [item.id, item])).values()]

let loadingMore = false
export async function loadMoreChats(): Promise<void> {
  if (loadingMore || !state.moreChats) return
  loadingMore = true
  const request = listRequest
  try {
    const page = Math.floor(state.chats.length / PAGE) + 1
    const items = await api<ChatItem[]>('GET', `/api/v1/chats/?page=${page}&include_folders=true`)
    if (request === listRequest) set({ chats: unique([...state.chats, ...items]), moreChats: items.length >= PAGE })
  } catch (e) {
    toast(message(e))
  } finally {
    loadingMore = false
  }
}

export const searchChats = (text: string): Promise<ChatItem[]> =>
  api<ChatItem[]>('GET', `/api/v1/chats/search?text=${encodeURIComponent(text)}&page=1`)

const keyOf = (id: string): string | undefined => Object.values(state.open).find((chat) => chat.id === id)?.key

export async function renameChat(id: string, title: string): Promise<void> {
  title = title.trim()
  if (!title) return
  const rename = (items: ChatItem[]): ChatItem[] => items.map((item) => (item.id === id ? { ...item, title } : item))
  const before = { chats: state.chats, pinned: state.pinned }
  set({ chats: rename(state.chats), pinned: rename(state.pinned) })
  try {
    await api('POST', `/api/v1/chats/${id}`, { chat: { title } })
    const key = keyOf(id)
    if (key) setChat(key, { title })
    // A list fetched before the rename may still be on its way; this one replaces it.
    void refreshChats()
  } catch (e) {
    set(before)
    toast(`Couldn't rename the chat. ${message(e)}`)
  }
}

export async function togglePin(id: string): Promise<void> {
  try {
    await api('POST', `/api/v1/chats/${id}/pin`)
  } catch (e) {
    toast(`Couldn't change the pin. ${message(e)}`)
  }
  await refreshChats()
}

export async function archiveChat(id: string): Promise<void> {
  try {
    await api('POST', `/api/v1/chats/${id}/archive`)
    forget(id)
    toast('Chat archived. You can find it in the web page under Archived Chats.')
  } catch (e) {
    toast(`Couldn't archive the chat. ${message(e)}`)
  }
  await refreshChats()
}

export async function deleteChat(id: string): Promise<void> {
  try {
    const key = keyOf(id)
    if (key) stop(key)
    await api('DELETE', `/api/v1/chats/${id}`)
    forget(id)
  } catch (e) {
    toast(`Couldn't delete the chat. ${message(e)}`)
  }
  await refreshChats()
}

function forget(id: string): void {
  const key = keyOf(id)
  if (!key) return
  if (state.current === key) startNewChat()
  const { [key]: _gone, ...open } = state.open
  set({ open })
}

// ------------------------------------------------------------ opening chats

export function startNewChat(temporary = false): void {
  const model = currentChat(state).model
  const chat = newChat(state.models.some((m) => m.id === model) && !state.app?.settings.defaultModel ? model : preferredModel(), temporary)
  // Finished chats are cheap to load again; ones still being answered or saved have to stay.
  const open = Object.fromEntries(Object.entries(state.open).filter(([, c]) => c.streaming || c.saveError || saving.has(c.key)))
  set({ open: { ...open, [chat.key]: chat }, current: chat.key })
}

const fromServer = (saved: any): Pick<OpenChat, 'id' | 'title' | 'history' | 'model'> => {
  const history: History = saved.chat?.history?.messages ? saved.chat.history : tree.emptyHistory()
  const last = tree.thread(history).findLast((m) => m.role === 'assistant')
  return {
    id: saved.id, title: saved.title, model: last?.model ?? saved.chat?.models?.[0] ?? '',
    history: { currentId: history.currentId ?? null, messages: history.messages }
  }
}

export async function openChat(id: string): Promise<void> {
  const existing = keyOf(id)
  const item = [...state.pinned, ...state.chats].find((c) => c.id === id)
  const chat = existing ? state.open[existing]! : { ...newChat(''), id, title: item?.title ?? 'Chat', loading: true }
  const open = Object.fromEntries(Object.entries(state.open).filter(([, c]) => c.id || c.streaming || c.saveError || saving.has(c.key)))
  set({ open: { ...open, [chat.key]: chat }, current: chat.key })
  await reloadChat(chat.key)
}

/** When the window comes back: catch up with other devices, and finish saves that failed. */
export function catchUp(): void {
  if (state.phase !== 'ready') return
  for (const chat of Object.values(state.open)) if (chat.saveError && !chat.streaming) void save(chat.key)
  void refreshChats()
  void reloadChat(state.current)
}

/** Picks up changes made in the web page or on another device. */
export async function reloadChat(key: string): Promise<void> {
  const chat = state.open[key]
  // Until a save is done, the server's copy is older than this one.
  if (!chat?.id || chat.streaming || chat.saveError || saving.has(key)) return
  try {
    const saved = await api<any>('GET', `/api/v1/chats/${chat.id}`)
    const now = state.open[key]
    if (!now || now.streaming || now.history !== chat.history) return
    const next = fromServer(saved)
    const same = JSON.stringify(next.history) === JSON.stringify(now.history)
    setChat(key, {
      ...next, history: same ? now.history : next.history, loading: false, loadError: null,
      model: now.loading ? next.model : now.model
    })
  } catch (e) {
    if (state.open[key]?.loading || state.open[key]?.loadError) setChat(key, { loading: false, loadError: message(e) })
  }
}

// ------------------------------------------------------------------- saving

const saving = new Map<string, Promise<void>>()

/** Saves run one after another per chat, so a first save's new ID is there for the next one. */
function save(key: string): Promise<void> {
  const run = (saving.get(key) ?? Promise.resolve()).then(() => saveNow(key))
  saving.set(key, run)
  void run.finally(() => { if (saving.get(key) === run) saving.delete(key) })
  return run
}

async function saveNow(key: string): Promise<void> {
  let chat = state.open[key]
  if (!chat || chat.temporary) return
  try {
    if (chat.id) {
      const saved = await api<any>('GET', `/api/v1/chats/${chat.id}`)
      chat = state.open[key]!
      const merged = tree.mergeHistories(saved?.chat?.history, chat.history)
      if (Object.keys(merged.messages).length !== Object.keys(chat.history.messages).length) setChat(key, { history: merged })
      await api('POST', `/api/v1/chats/${chat.id}`, { chat: payload(chat, merged) })
    } else {
      const saved = await api<{ id: string }>('POST', '/api/v1/chats/new', { chat: { ...payload(chat, chat.history), title: chat.title } })
      setChat(key, { id: saved.id })
    }
    setChat(key, { saveError: null })
    void refreshChats()
  } catch (e) {
    setChat(key, { saveError: message(e) })
  }
}
export const retrySave = (key: string): Promise<void> => save(key)

function payload(chat: OpenChat, history: History): object {
  // A reply still being written is saved when it's finished.
  if (chat.streaming) history = tree.removeLeaf(history, chat.streaming.messageId)
  const messages = tree.thread(history)
  return { models: [chat.model], history, messages, files: tree.documents(messages), timestamp: Date.now() }
}

// ------------------------------------------------------------------ sending

const seconds = (): number => Math.floor(Date.now() / 1000)

/** Sends a message after `parentId`; editing an earlier message sends a sibling of it. */
export async function send(key: string, text: string, files: Attachment[], parentId?: string | null): Promise<void> {
  const chat = state.open[key]
  if (!chat || chat.streaming || !chat.model) return
  const user: Message = {
    id: crypto.randomUUID(), parentId: parentId === undefined ? chat.history.currentId : parentId, childrenIds: [],
    role: 'user', content: text, timestamp: seconds(), models: [chat.model], ...(files.length ? { files } : {})
  }
  const isFirst = Object.keys(chat.history.messages).length === 0
  setChat(key, { history: tree.append(chat.history, user), ...(isFirst ? { title: tree.titleFromText(text || files[0]?.name || '') } : {}) })
  // Saved right away: the question is kept even if the reply never comes.
  void save(key)
  await answer(key, user.id, isFirst)
}

const replies = new Map<string, { key: string; isFirst: boolean }>()

/** Asks the model to reply to a user message. Asking again adds another version next to the first. */
export async function answer(key: string, userId: string, isFirst = false): Promise<void> {
  const chat = state.open[key]
  if (!chat || chat.streaming || !chat.model) return
  const model = state.models.find((m) => m.id === chat.model)
  const reply: Message = {
    id: crypto.randomUUID(), parentId: userId, childrenIds: [], role: 'assistant', content: '', model: chat.model,
    modelName: model?.name ?? chat.model, modelIdx: 0, timestamp: seconds()
  }
  const history = tree.append(chat.history, reply)
  const startedAt = Date.now()
  setChat(key, { history, streaming: { messageId: reply.id, draft: tree.emptyDraft(), startedAt } })
  replies.set(reply.id, { key, isFirst })

  const messages = tree.thread(history, userId)
  const settings = state.app!.settings
  const now = new Date()
  const files = tree.documents(messages)
  const search = state.webSearch && canSearchWeb(state)
  const body = {
    model: chat.model,
    stream: true,
    messages: await tree.buildMessages(messages, settings.instructions, imageData),
    params: {
      ...(settings.temperature === null ? {} : { temperature: settings.temperature }),
      // Has the server look things up (web, knowledge, tools) before the model answers. In its other mode
      // the model asks for tools as it goes, which the server only supports for its own web page.
      function_calling: 'legacy'
    },
    features: { web_search: search },
    ...(model?.tools.length ? { tool_ids: model.tools } : {}),
    ...(files.length ? { files } : {}),
    // Fills in the placeholders admins can use in a model's system prompt.
    variables: {
      '{{USER_NAME}}': state.app!.user?.name ?? '',
      '{{USER_LANGUAGE}}': navigator.language,
      '{{CURRENT_DATE}}': now.toLocaleDateString('en-CA'),
      '{{CURRENT_TIME}}': now.toLocaleTimeString(),
      '{{CURRENT_DATETIME}}': `${now.toLocaleDateString('en-CA')} ${now.toLocaleTimeString()}`,
      '{{CURRENT_WEEKDAY}}': now.toLocaleDateString('en-US', { weekday: 'long' }),
      '{{CURRENT_TIMEZONE}}': Intl.DateTimeFormat().resolvedOptions().timeZone
    }
  }
  // Stopped while the images were loading.
  if (state.open[key]?.streaming?.messageId !== reply.id) return
  window.app.startChat(reply.id, body)
}

const images = new Map<string, Promise<string | null>>()
export function imageData(file: Attachment): Promise<string | null> {
  const location = tree.imageLocation(file)
  if (!location) return Promise.resolve(null)
  if (location.startsWith('data:')) return Promise.resolve(location)
  let loading = images.get(location)
  if (!loading) {
    loading = window.app.dataUrl(location).then((reply) => {
      if (reply.ok) return reply.data
      images.delete(location)
      return null
    })
    images.set(location, loading)
  }
  return loading
}

function receive(event: ChatEvent): void {
  const target = replies.get(event.id)
  const chat = target && state.open[target.key]
  if (!target || chat?.streaming?.messageId !== event.id) return
  const streaming = chat.streaming
  if (event.type === 'data') {
    setChat(target.key, { streaming: { ...streaming, draft: tree.applyEvents(streaming.draft, event.events, Date.now()) } })
  } else {
    finish(event.id, event.type === 'error' ? event.message : undefined)
  }
}

function finish(messageId: string, error?: string, stopped = false): void {
  const { key, isFirst } = replies.get(messageId)!
  replies.delete(messageId)
  const chat = state.open[key]
  if (!chat?.streaming) return
  const { draft } = chat.streaming
  const empty = !draft.text && !draft.reasoning
  const failure = error ?? draft.error ?? (empty && !stopped ? 'The model sent back an empty reply.' : undefined)
  if (empty && !failure) {
    // Stopped before anything arrived: go back to the unanswered question.
    setChat(key, { streaming: null, history: tree.removeLeaf(chat.history, messageId) })
    return
  }
  const content = tree.draftContent(draft, Date.now())
  const reply: Message = {
    ...chat.history.messages[messageId]!,
    content, done: true,
    ...(draft.sources.length ? { sources: draft.sources } : {}),
    ...(draft.usage ? { usage: draft.usage } : {}),
    ...(failure ? { error: { content: failure } } : {})
  }
  setChat(key, {
    streaming: null,
    history: { ...chat.history, messages: { ...chat.history.messages, [messageId]: reply } }
  })
  void save(key)
  if (isFirst && !failure && !chat.temporary && draft.text) void nameChat(key)
  if (!failure && state.app?.settings.notifyWhenDone && !document.hasFocus()) {
    window.app.notify(chat.title, tree.plainText(reply).slice(0, 160))
  }
}

export function stop(key: string): void {
  const streaming = state.open[key]?.streaming
  if (!streaming) return
  window.app.stopChat(streaming.messageId)
  finish(streaming.messageId, undefined, true)
}

async function nameChat(key: string): Promise<void> {
  const chat = state.open[key]!
  const body = {
    model: chat.model,
    messages: tree.thread(chat.history).map((m) => ({ role: m.role, content: tree.plainText(m).slice(0, 4000) }))
  }
  // Renamed in newer servers.
  const reply = await api('POST', '/api/v1/system_model/title/completions', body)
    .catch(() => api('POST', '/api/v1/tasks/title/completions', body))
    .catch(() => null)
  const title = tree.titleFromReply(reply)
  if (!title) return
  await saving.get(key)
  const now = state.open[key]
  // Leave it alone if it was renamed by hand in the meantime.
  if (now?.id && now.title === chat.title) await renameChat(now.id, title)
}

/** Shows another version of a message, at the end of its newest branch. */
export function showVersion(key: string, id: string): void {
  const chat = state.open[key]
  if (!chat || chat.streaming) return
  setChat(key, { history: { ...chat.history, currentId: tree.newestLeaf(chat.history, id) } })
}

export async function exportChat(id: string): Promise<void> {
  try {
    const saved = await api<any>('GET', `/api/v1/chats/${id}`)
    const { history, title } = fromServer(saved)
    const body = tree.thread(history).map((m) =>
      `## ${m.role === 'user' ? 'You' : m.modelName ?? m.model ?? 'Assistant'}\n\n${tree.plainText(m)}`).join('\n\n')
    if (await window.app.saveText(`${title}.md`, `# ${title}\n\n${body}\n`)) toast('Chat exported.')
  } catch (e) {
    toast(`Couldn't export the chat. ${message(e)}`)
  }
}
