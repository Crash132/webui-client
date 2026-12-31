import { useSyncExternalStore } from 'react'
import { artifactsIn, openedPage, whyNoArtifacts, type Artifact, type MadeArtifact } from '../../../shared/artifacts'
import * as tree from '../../../shared/chat'
import type { Attachment, Draft, History, Message } from '../../../shared/chat'
import * as options from '../../../shared/controls'
import type { Controls, Picks } from '../../../shared/controls'
import { errorMessage } from '../../../shared/errors'
import * as extras from '../../../shared/extras'
import type { Offer, ServerTool } from '../../../shared/extras'
import * as folders from '../../../shared/folders'
import type { Folder } from '../../../shared/folders'
import * as native from '../../../shared/native'
import type { LiveEvent, Question } from '../../../shared/native'
import * as preferences from '../../../shared/preferences'
import type { WebSettings } from '../../../shared/preferences'
import type { AppState, ChatEvent, Live, ServerConfig, Settings, User } from '../../../shared/types'
import { artifactPanel, type OpenArtifact } from './artifacts'

export interface Model {
  id: string
  name: string
  description: string
  /** The filters that work with this model. */
  filters: string[]
  controls: Controls
  info?: native.ModelInfo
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
  /** The model was picked here, and the server doesn't know yet. */
  unsavedModel?: boolean
  history: History
  temporary: boolean
  loading: boolean
  loadError: string | null
  saveError: string | null
  /** The section to start a new chat in. Once the chat is saved, the server knows where it is. */
  folderId?: string
  /** Whether its messages make images, where that takes a button. Until someone uses it, the model's settings decide. */
  images?: boolean
  /** The chat's settings from the web page. */
  params?: Record<string, unknown>
  /** The reply being written, if any. */
  streaming: Streaming | null
}

/** The chats in a section, as far as they have been loaded. */
export interface SectionChats { items: ChatItem[]; pages: number; more: boolean; error?: string }

export interface Streaming {
  messageId: string
  draft: Draft
  startedAt: number
  stopping?: boolean
  /** Asked over the live connection. Questions saved with the reply are found in the draft. */
  question?: Question
}

export interface State {
  phase: 'loading' | 'sign-in' | 'ready'
  app: AppState | null
  notice: string | null
  models: Model[]
  modelsError: string | null
  /** The controls of every model, including those left out of `models`. */
  controls: Record<string, Controls>
  /** Options picked for them, as in the user's settings on the server. */
  picks: Picks
  pinned: ChatItem[]
  chats: ChatItem[]
  moreChats: boolean
  /** The user's sections, or null if the server has none for them. Then `chats` has every chat. */
  folders: Folder[] | null
  /** By folder ID, for sections that have been opened. */
  folderChats: Record<string, SectionChats>
  chatsError: string | null
  current: string
  open: Record<string, OpenChat>
  webSearch: boolean
  /** The user's settings from the web page, or null as long as nobody knows them. */
  web: WebSettings | null
  /** Every tool on the server that this person may use. */
  tools: ServerTool[]
  /** Tools that they don't want to sign in to now. */
  notNow: string[]
  toast: string | null
  /** The artifact beside the chat. */
  artifact: OpenArtifact | null
  /** The list of this chat's artifacts is there instead. */
  artifactList: boolean
  /** By message ID, pages that a reply wanted to open and only the web page can show. The server doesn't save these. */
  links: Record<string, { url: string; label: string }[]>
}

const PAGE = 60

const newChat = (model: string, temporary = false): OpenChat => ({
  key: crypto.randomUUID(), id: null, title: 'New chat', model, history: tree.emptyHistory(), temporary,
  loading: false, loadError: null, saveError: null, streaming: null
})

const first = newChat('')
let state: State = {
  phase: 'loading', app: null, notice: null, models: [], modelsError: null, controls: {}, picks: {},
  pinned: [], chats: [], moreChats: false, folders: null, folderChats: {},
  chatsError: null, current: first.key, open: { [first.key]: first }, webSearch: false, web: null, tools: [], notNow: [], toast: null, artifact: null, artifactList: false, links: {}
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
  readonly status: number
  constructor(status: number, message: string) { super(message); this.status = status }
  /** The connection or a proxy gave up, so the server may have done what was asked all the same. */
  get unsure(): boolean { return [0, 408, 502, 503, 504].includes(this.status) || this.status >= 520 }
  /** The server doesn't have it, or not for this person. Asking again won't change that. */
  get refused(): boolean { return this.status >= 400 && this.status < 500 && ![408, 429].includes(this.status) }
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
  window.app.onLive(receiveLive)
  window.app.onSignedOut((notice) => leave(notice))
  window.app.onArtifact((news) => void artifacts.news(news))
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
  await Promise.all([checkServer(), refreshChats()])
}

function leave(notice: string | null): void {
  signedInAt = ++asked
  for (const id of runs.keys()) forgetRun(id)
  unsavedPicks = []
  savedPicks = {}
  openedHere.clear()
  openedBy.clear()
  closeArtifact()
  const blank = newChat('')
  set({
    phase: 'sign-in', notice, models: [], controls: {}, picks: {}, pinned: [], chats: [], folders: null, folderChats: {},
    current: blank.key, open: { [blank.key]: blank }, app: state.app && { ...state.app, user: null }, webSearch: false, web: null, tools: [], notNow: [], links: {}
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

/** The kind of tool calling chosen on the web page, for the chat or for all of them. */
const callingFor = (chat: OpenChat, s: State): unknown => chat.params?.function_calling ?? s.web?.params?.function_calling

/** Whether a chat can search the web: only if the user asks for it, whenever the model sees fit, or not at all. */
export function webSearchFor(chat: OpenChat, s: State): ReturnType<typeof native.searchMode> {
  const user = s.app?.user
  const allowed = !withoutTools(chat, s) && (user?.role === 'admin' || user?.permissions?.features?.web_search !== false)
  return allowed ? native.searchMode(s.app?.server?.config, s.models.find((m) => m.id === chat.model)?.info, callingFor(chat, s)) : 'off'
}

/** Whether the server runs the whole reply itself, tools and saving included. */
const runsReplies = (s: State = state): boolean => native.runsReplies(s.app?.server?.config.version)
/** Newer servers only give a temporary chat its tools over the live connection, which needs a full sign-in. */
export const withoutTools = (chat: OpenChat, s: State): boolean => chat.temporary && runsReplies(s) && !s.app?.liveId

export const setWebSearch = (on: boolean): void => set({ webSearch: on })

/**
 * Whether a chat can make images: whenever the model sees fit, only if the user asks for it, or not at all. With
 * legacy tool calling the server makes one for every single message, so there it takes a button.
 */
export function imagesFor(chat: OpenChat, s: State): 'off' | 'ask' | 'auto' {
  const info = s.models.find((m) => m.id === chat.model)?.info
  if (withoutTools(chat, s) || !extras.allows('image_generation', s.app?.server?.config, s.app?.user, info)) return 'off'
  return native.callsTools(s.app?.server?.config.version, info, callingFor(chat, s)) ? 'auto' : 'ask'
}
/** Whether the Image button is on, where there is one. */
export const imagesOn = (chat: OpenChat, s: State): boolean =>
  chat.images ?? extras.onByDefault('image_generation', s.models.find((m) => m.id === chat.model)?.info)

/** Signing in happens in the browser, at the server. The app looks again when its window comes back. */
export function signInToTool({ id, name }: ServerTool): void {
  window.app.openExternal(extras.signInAddress(state.app!.server!.url, id))
  toast(`Sign in to ${name ?? id} in your browser, then come back. If the page says you aren't signed in, sign in to Open WebUI there first.`)
}
export const notNow = (id: string): void => set({ notNow: [...state.notNow, id] })

export const setImages = (on: boolean): void => setChat(state.current, { images: on })

// ----------------------------------------------------- what the server offers

let asked = 0
/** By path, which request the answer in use came from. */
const shown = new Map<string, number>()
let signedInAt = 0

/** Answers can overtake each other, so one that is older than what is shown is left out. */
async function fresh<T>(path: string, show?: (data: T) => void): Promise<T> {
  const mine = ++asked
  const data = await api<T>('GET', path)
  if (mine < signedInAt) throw new Error('That was for an earlier sign-in.')
  if (mine > (shown.get(path) ?? 0)) {
    shown.set(path, mine)
    show?.(data)
  }
  return data
}

/** Whatever hasn't changed stays the same object, so that nothing on screen is made anew for it. */
const keep = <T extends object>(old: T, now: T): T => Object.fromEntries(Object.entries(now).map(([key, value]) => {
  const before = (old as Record<string, unknown>)[key]
  return [key, JSON.stringify(before) === JSON.stringify(value) ? before : value]
})) as T

function showConfig(config: ServerConfig): void {
  const { app } = state
  if (!config?.features) throw new Error("The server didn't send its settings.")
  if (!app?.server) return
  const { version } = app.server.config
  // Who runs the replies is settled at sign-in, along with the live connection for them.
  const same = native.runsReplies(version) === native.runsReplies(config.version)
  set({ app: { ...app, server: { ...app.server, config: keep(app.server.config, same ? config : { ...config, version }) } } })
}

function showUser(user: Partial<User>): void {
  const { app } = state
  if (app?.user) set({ app: { ...app, user: keep(app.user, { ...app.user, ...user }) } })
}

/** Tools have to ask if nobody can tell whether they may do without. */
const ASK_FIRST = { ui: { params: { tool_approval_mode: 'ask' } } }

/**
 * Asks for everything an administrator can change that decides what goes with a message. Each answer is used as
 * soon as it is here; what comes back is only for a message, and null if any of it couldn't be found out.
 */
async function checkServer(): Promise<Offer | null> {
  const orNone = <T>(none: T) => (e: unknown): T => {
    if (e instanceof RequestError && e.refused) return none
    throw e
  }
  const saves = pickSaves
  // The server doesn't show the profile to API keys, only what they may do.
  const user = state.app?.user?.id
    ? fresh<User>('/api/v1/auths/', showUser)
    : fresh<User['permissions']>('/api/v1/users/permissions', (permissions) => showUser({ permissions })).catch(orNone(undefined))
  try {
    const [tools, skills, settings] = await Promise.all([
      fresh<Offer['tools']>('/api/v1/tools/', (tools) => set({ tools: tools ?? [] })).catch(orNone([])),
      fresh<Offer['skills']>('/api/v1/skills/').catch(orNone([])),
      fresh<any>('/api/v1/users/user/settings', (settings) => {
        set({ web: settings?.ui ?? {} })
        showPicksFrom(settings, saves)
      }).catch(orNone(ASK_FIRST)),
      user, fresh('/api/config', showConfig), loadModels(true)
    ])
    return { tools: tools ?? [], skills: skills ?? [], settings }
  } catch {
    return null
  }
}

/** Keeps up with the server between messages, so that its changes show in the window. */
function refresh(): void {
  if (state.phase === 'ready') void checkServer()
}

/** How long a message waits for that. */
const PATIENCE = 3000

/** The same for a message that is about to be sent. A late answer is as good as none: what we have may be old. */
function checkForMessage(): Promise<Offer | null> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), PATIENCE) })
  return Promise.race([checkServer(), late]).finally(() => clearTimeout(timer))
}

// ------------------------------------------------------------------- models

export async function loadModels(must = false): Promise<void> {
  const since = signedInAt
  try {
    await fresh<{ data: any[] }>('/api/models', showModels)
  } catch (e) {
    if (since === signedInAt) set({ modelsError: message(e) })
    if (must) throw e
  }
}

function showModels({ data }: { data: any[] }): void {
  const controls = Object.fromEntries((data ?? []).map((m) => [m.id, options.controlsOf(m)]))
  const models: Model[] = (data ?? [])
    .filter((m) => !m.info?.meta?.hidden)
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      description: m.info?.meta?.description ?? '',
      filters: (m.filters ?? []).map((filter: { id: string }) => filter.id),
      controls: controls[m.id]!,
      info: m.info
    }))
  set({ models, controls, modelsError: null })
  const chat = currentChat(state)
  if (!models.some((m) => m.id === chat.model) && !chat.id && !chat.streaming) setChat(chat.key, { model: preferredModel() })
}

/** Newer servers save only the model's ID with a reply. */
export const modelNameOf = (s: State, m: Message): string =>
  m.modelName ?? s.models.find((model) => model.id === m.model)?.name ?? m.model ?? 'Assistant'

function preferredModel(): string {
  const wanted = [state.app?.settings.defaultModel, ...(state.app?.server?.config.default_models ?? '').split(',')]
  return wanted.find((id) => id && state.models.some((m) => m.id === id.trim()))?.trim() ?? state.models[0]?.id ?? ''
}

/** Saved with the chat right away, where other devices and the web page look for it. */
export function chooseModel(id: string): void {
  const { key, history, temporary } = currentChat(state)
  // One that hasn't been sent yet is saved with its first message.
  const kept = !temporary && (!!state.open[key]!.id || Object.keys(history.messages).length > 0)
  setChat(key, { model: id, ...(kept ? { unsavedModel: true } : {}) })
  void saveModel(key)
}

const savingModel = new Set<string>()
let modelTimer: ReturnType<typeof setTimeout> | undefined

/** Sends the model and nothing else, so that it can't take away messages from elsewhere. */
async function saveModel(key: string): Promise<void> {
  if (savingModel.has(key)) return
  savingModel.add(key)
  try {
    for (;;) {
      const chat = state.open[key]
      // Sending a message saves its model too, so a pick made meanwhile has to come after that.
      const sending = !!chat?.streaming && runs.get(chat.streaming.messageId)?.started === false
      if (!chat?.unsavedModel || !chat.id || sending || saving.has(key)) return
      await api('POST', `/api/v1/chats/${chat.id}`, { chat: { models: [chat.model] } })
      if (state.open[key]?.model === chat.model) setChat(key, { unsavedModel: false })
    }
  } catch (e) {
    if (e instanceof RequestError && e.status >= 400 && e.status < 500 && !e.unsure) toast(`Couldn't save the model for this chat. ${message(e)}`)
    else modelTimer ??= setTimeout(() => { modelTimer = undefined; saveModels() }, 15_000)
  } finally {
    savingModel.delete(key)
  }
}

/** Tries again with every pick that hasn't been saved. */
function saveModels(): void {
  for (const chat of Object.values(state.open)) if (chat.unsavedModel) void saveModel(chat.key)
}

// ----------------------------------------------------------- model controls

/** The picks as the server has them, and the ones it doesn't have yet. */
let savedPicks: Picks = {}
let unsavedPicks: [model: string, control: string, option: string | null][] = []
let savingPicks = false
/** How many times they were saved. Settings that were asked for before that are too old to show. */
let pickSaves = 0
const showPicks = (): void => set({ picks: unsavedPicks.reduce((picks, pick) => options.withPick(picks, ...pick), savedPicks) })

function showPicksFrom(settings: unknown, saves: number): void {
  if (savingPicks || saves !== pickSaves) return
  savedPicks = options.picksIn(settings)
  showPicks()
}

/** Picks an option for a model, or its default (null). Saved where the web page keeps it. */
export function pickOption(model: string, control: string, option: string | null): void {
  unsavedPicks.push([model, control, option])
  showPicks()
  if (!savingPicks) void savePicks()
}

async function savePicks(): Promise<void> {
  savingPicks = true
  pickSaves++
  while (unsavedPicks.length) {
    // A slider passes through several options on its way.
    await new Promise((resolve) => setTimeout(resolve, 250))
    const picks = unsavedPicks
    unsavedPicks = []
    if (!picks.length) break // Signed out.
    try {
      // Read right before, so that nothing the web page has changed gets lost. If that fails, nothing is written.
      const settings = await api('GET', '/api/v1/users/user/settings')
      const next = picks.reduce((all, pick) => options.withPick(all, ...pick), options.picksIn(settings))
      await api('POST', '/api/v1/users/user/settings/update', options.settingsWithPicks(settings, next))
      if (state.phase === 'ready') savedPicks = next
    } catch (e) {
      toast(`Couldn't save that choice. ${message(e)}`)
    }
    showPicks()
  }
  savingPicks = false
}

/**
 * An option can be taken away while it is still on offer here. The question stays in the chat; with the models
 * loaded again, the choice is back to the default and Try again works.
 */
async function checkOptions(error: unknown): Promise<void> {
  if (!options.optionGone(error)) return
  const sent = JSON.stringify(options.picksToSend(state.picks, state.controls))
  await loadModels()
  toast(JSON.stringify(options.picksToSend(state.picks, state.controls)) === sent
    ? "The server doesn't have that option any more. Pick another one, then choose Try again below your message."
    : "The server doesn't have that option any more, so it's back to the default. Choose Try again below your message.")
}

// ----------------------------------------------------------------- the list

/** Goes up when a list that is still on its way can no longer be used. */
let listRequest = 0
/** Changes to sections that the server doesn't have yet. */
let changes = 0

export async function refreshChats(): Promise<void> {
  // The lists would still show how things were. The last change refreshes them.
  if (changes) return
  const request = ++listRequest
  const pages = Math.max(1, Math.ceil(state.chats.length / PAGE))
  try {
    const sections = await loadFolders()
    if (request !== listRequest) return
    // Shown ahead of the chats, but not the other way around: chats leave the main list only if they have a section.
    if (sections && state.folders) set({ folders: sections })
    const [pinned, inSections, ...loaded] = await Promise.all([
      api<ChatItem[]>('GET', '/api/v1/chats/pinned').catch(() => []),
      Promise.all(opened(sections).map(async ({ id }) => [id, await loadSection(id)] as const)),
      ...Array.from({ length: pages }, (_, i) => api<ChatItem[]>('GET', listPath(i + 1, sections)))
    ])
    if (request !== listRequest) return
    set({
      folders: sections, folderChats: Object.fromEntries(inSections),
      pinned: pinned.map(named), chats: unique(loaded.flat()).map(named), moreChats: loaded.at(-1)!.length >= PAGE, chatsError: null
    })
  } catch (e) {
    if (request === listRequest) set({ chatsError: message(e) })
  }
}

/** Without sections, chats that are in one belong with the others. */
const listPath = (page: number, sections: Folder[] | null): string => `/api/v1/chats/?page=${page}&include_folders=${!sections}`

const UNNAMED = 'New Chat'
/** Until the server has named a new chat, show the start of its first question. */
const named = (item: ChatItem): ChatItem => {
  const key = item.title === UNNAMED ? keyOf(item.id) : undefined
  return key ? { ...item, title: state.open[key]!.title } : item
}

const unique = (items: ChatItem[]): ChatItem[] => [...new Map(items.map((item) => [item.id, item])).values()]

let loadingMore = false
export async function loadMoreChats(): Promise<void> {
  if (loadingMore || !state.moreChats) return
  loadingMore = true
  const request = listRequest
  try {
    const page = Math.floor(state.chats.length / PAGE) + 1
    const items = await api<ChatItem[]>('GET', listPath(page, state.folders))
    if (request === listRequest) set({ chats: unique([...state.chats, ...items.map(named)]), moreChats: items.length >= PAGE })
  } catch (e) {
    toast(message(e))
  } finally {
    loadingMore = false
  }
}

export const searchChats = (text: string): Promise<ChatItem[]> =>
  api<ChatItem[]>('GET', `/api/v1/chats/search?text=${encodeURIComponent(text)}&page=1`)

/** Changes every list a chat can be in. */
const inLists = (change: (items: ChatItem[]) => ChatItem[]): Pick<State, 'chats' | 'pinned' | 'folderChats'> => ({
  chats: change(state.chats), pinned: change(state.pinned),
  folderChats: Object.fromEntries(Object.entries(state.folderChats).map(([id, list]) => [id, { ...list, items: change(list.items) }]))
})
const listed = (id: string): ChatItem | undefined =>
  [state.pinned, state.chats, ...Object.values(state.folderChats).map((list) => list.items)].flat().find((item) => item.id === id)

const keyOf = (id: string): string | undefined => Object.values(state.open).find((chat) => chat.id === id)?.key

export async function renameChat(id: string, title: string): Promise<void> {
  title = title.trim()
  if (!title) return
  const before = { chats: state.chats, pinned: state.pinned, folderChats: state.folderChats }
  set(inLists((items) => items.map((item) => (item.id === id ? { ...item, title } : item))))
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
    if (key) await stop(key)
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
  const run = state.open[key]!.streaming?.messageId
  if (run) forgetRun(run)
  if (state.current === key) startNewChat()
  const { [key]: _gone, ...open } = state.open
  set({ open })
}

// ---------------------------------------------------------------- sections

const SECTION_PAGE = 10

/**
 * Sections opened or closed here that the server won't remember, because someone else shared them.
 * Forgotten when the app closes.
 */
const openedHere = new Map<string, boolean>()

/** The user's folders, or null if the server has none for them. */
async function loadFolders(): Promise<Folder[] | null> {
  if (!folders.hasFolders(state.app?.server?.config, state.app?.user)) return null
  try {
    const all = await api<Folder[]>('GET', '/api/v1/folders/')
    return all.map(({ id, name, user_id, parent_id, is_expanded, write_access }) =>
      ({ id, name, user_id, parent_id, is_expanded: openedHere.get(id) ?? is_expanded, write_access }))
  } catch (e) {
    // Turned off or not allowed after all. With any other trouble, what was there stays.
    return e instanceof RequestError && [401, 403, 404].includes(e.status) ? null : state.folders
  }
}

/** The sections whose chats are in view: open, and not inside a closed one. */
const opened = (all: Folder[] | null): Folder[] =>
  folders.flatten(folders.sectionsOf(all ?? []), (section) => section.is_expanded).map(({ section }) => section).filter((section) => section.is_expanded)

async function loadSection(id: string): Promise<SectionChats> {
  const pages = state.folderChats[id]?.pages ?? 1
  try {
    const loaded = await Promise.all(Array.from({ length: pages }, (_, i) =>
      api<ChatItem[]>('GET', `/api/v1/chats/folder/${encodeURIComponent(id)}/list?page=${i + 1}&sort_by=updated_at&sort_dir=desc`)))
    return { items: unique(loaded.flat()).map(named), pages, more: loaded.at(-1)!.length >= SECTION_PAGE }
  } catch (e) {
    return { ...(state.folderChats[id] ?? { items: [], pages: 1, more: false }), error: message(e) }
  }
}

async function showSection(id: string): Promise<void> {
  const request = listRequest
  const list = await loadSection(id)
  // Otherwise a refresh is on its way, and brings them too.
  if (request === listRequest) set({ folderChats: { ...state.folderChats, [id]: list } })
}

export async function loadMoreInSection(id: string): Promise<void> {
  const list = state.folderChats[id]
  if (list && !list.error) set({ folderChats: { ...state.folderChats, [id]: { ...list, pages: list.pages + 1 } } })
  await refreshChats()
}

/** Changes to sections go to the server one after another, so that the last one counts. */
let changing: Promise<unknown> = Promise.resolve()
async function change(problem: string, work: () => Promise<unknown>): Promise<boolean> {
  changes++
  listRequest++
  const run = changing.then(work)
  changing = run.catch(() => {})
  let done = true
  try {
    await run
  } catch (e) {
    done = false
    toast(`${problem} ${message(e)}`)
  }
  changes--
  // Also puts things back if it didn't work.
  await refreshChats()
  return done
}

const setFolder = (id: string, patch: Partial<Folder>): void =>
  set({ folders: state.folders?.map((folder) => (folder.id === id ? { ...folder, ...patch } : folder)) ?? null })

export async function toggleSection(id: string): Promise<void> {
  const folder = state.folders?.find((f) => f.id === id)
  if (!folder) return
  const is_expanded = !folder.is_expanded
  setFolder(id, { is_expanded })
  const saved = change(`Couldn't save that "${folder.name}" is ${is_expanded ? 'open' : 'closed'}.`, async () => {
    const now = await api<Folder>('POST', folders.folderPath(id, '/update/expanded'), { is_expanded })
    if (now.is_expanded === is_expanded) openedHere.delete(id)
    else openedHere.set(id, is_expanded)
  })
  // The sections inside may be open already.
  for (const section of opened(state.folders)) if (!state.folderChats[section.id]) void showSection(section.id)
  await saved
}

export async function createSection(name: string): Promise<void> {
  name = name.trim()
  if (name) await change("Couldn't add the section.", () => api('POST', '/api/v1/folders/', { name }))
}

export async function renameSection(id: string, name: string): Promise<void> {
  name = name.trim()
  if (!name) return
  setFolder(id, { name })
  await change("Couldn't rename the section.", () => api('POST', folders.folderPath(id, '/update'), { name }))
}

/** Deletes a section and the ones inside it. The chats in them are kept. */
export async function deleteSection(id: string): Promise<void> {
  await change("Couldn't delete the section.", () => api('DELETE', folders.deleteFolderPath(id)))
}

/** Puts a chat in a section, or takes it out of the one it is in (null). A reply that is being written carries on. */
export async function moveChat(id: string, folderId: string | null): Promise<void> {
  const item = listed(id)
  const pinned = state.pinned.some((c) => c.id === id)
  const folder = state.folders?.find((f) => f.id === folderId)
  if (item && !pinned) {
    const lists = inLists((items) => items.filter((c) => c.id !== id))
    const add = (items: ChatItem[]): ChatItem[] => [...items, item].sort((a, b) => b.updated_at - a.updated_at)
    if (folderId === null) lists.chats = add(lists.chats)
    else if (lists.folderChats[folderId]) lists.folderChats[folderId] = { ...lists.folderChats[folderId], items: add(lists.folderChats[folderId].items) }
    set(lists)
  }
  const moved = await change("Couldn't move the chat.", () => api('POST', `/api/v1/chats/${id}/folder`, { folder_id: folderId }))
  if (!moved) return
  // Say so where the list doesn't show it.
  const where = folder ? `in "${folder.name}"` : 'not in a section any more'
  if (pinned) toast(`The chat is ${where}. It stays under Pinned until you unpin it.`)
  else if (!item || (folder && !opened(state.folders).some((f) => f.id === folderId))) toast(`The chat is ${where}.`)
}

/** Where a chat is, for the lists that don't tell. */
export const folderOf = async (id: string): Promise<string | null> =>
  (await api<{ folder_id?: string | null }>('GET', `/api/v1/chats/${id}`)).folder_id ?? null

/** The section a new chat will be in, if it is still there. */
export const sectionFor = (chat: OpenChat, s: State): Folder | undefined =>
  chat.id || chat.temporary ? undefined : s.folders?.find((folder) => folder.id === chat.folderId && folder.write_access)

/** Makes a request that may create a chat, in its section if it has one. */
async function creating<T>(key: string, request: (where: { folder_id?: string }) => Promise<T>): Promise<T> {
  const folder = sectionFor(state.open[key]!, state)
  if (!folder) return request({})
  try {
    return await request({ folder_id: folder.id })
  } catch (e) {
    // The server creates nothing if the folder isn't there. The message matters more than where it goes.
    if (!(e instanceof RequestError) || e.status !== 404) throw e
    const now = await loadFolders()
    if (now?.some((f) => f.id === folder.id && f.write_access)) throw e
    if (state.open[key]) setChat(key, { folderId: undefined })
    toast(`"${folder.name}" is gone, so this chat isn't in a section.`)
    return request({})
  }
}

// --------------------------------------------------------------- artifacts

const artifacts = artifactPanel({
  get: () => state.artifact, set: (artifact) => set({ artifact, artifactList: false }), api, toast,
  where: () => ({ config: state.app?.server?.config, user: state.app?.user })
})

export const openArtifact = artifacts.open
export const refreshArtifact = artifacts.refresh
export const chooseSites = artifacts.chooseSites
export const toolsAllowed = artifacts.toolsAllowed
export const forgetTools = artifacts.forgetTools

/** Closes the panel beside the chat, whatever is in it. */
export function closeArtifact(): void {
  artifacts.close()
  if (state.artifactList) set({ artifactList: false })
}

/** Shows the list of this chat's artifacts beside it. */
export function listArtifacts(): void {
  artifacts.close()
  set({ artifactList: true })
}

/** From the button at the top of the chat: closes the panel, or opens the artifact, or the list if there are several. */
export function toggleArtifacts(made: MadeArtifact[]): void {
  if (state.artifact || state.artifactList) closeArtifact()
  else if (made.length === 1) void openArtifact(made[0]!.id, made[0]!.title)
  else listArtifacts()
}
export const answerArtifact = artifacts.answer
export const restyleArtifact = artifacts.restyle
export const printArtifact = artifacts.print

/** Where the web page shows it. */
export const artifactAddress = (id: string): string => `${state.app!.server!.url}/artifacts/${id}`

export async function searchArtifacts(query: string, page: number): Promise<{ items: Artifact[]; total: number }> {
  const why = whyNoArtifacts(state.app?.server?.config, state.app?.user)
  if (why) throw new Error(why)
  return api('GET', `/api/v1/artifacts/search?query=${encodeURIComponent(query)}&page=${page}`)
}

/** Replies that have opened an artifact, so that one closed since then stays closed. */
const openedBy = new Set<string>()

/** The model wants something shown beside the chat. */
function showPage({ chat_id: chatId, message_id: messageId = '', data }: LiveEvent): void {
  const run = runs.get(messageId)
  const key = run?.key ?? (chatId ? keyOf(chatId) : undefined)
  const page = openedPage(data.data, state.app?.server?.url ?? '', run?.temporary ? undefined : chatId)
  if (!key || !page) return
  if ('artifact' in page) {
    openedBy.add(messageId)
    if (key === state.current) void openArtifact(page.artifact)
  } else if (!state.links[messageId]?.some((link) => link.url === page.url)) {
    set({ links: { ...state.links, [messageId]: [...(state.links[messageId] ?? []), page] } })
  }
}

/** Where to watch a video that a reply made: in its chat on the web page, or by itself if the chat isn't saved. */
export function watchVideo(key: string, file: Attachment): void {
  const chatId = state.open[key]?.id
  window.app.openExternal(state.app!.server!.url + (chatId ? `/c/${encodeURIComponent(chatId)}` : tree.imageLocation(file)))
}

/** The same for a finished reply, where the server had no way to say so, as with an API key. */
function showArtifact(key: string, reply: Message): void {
  const made = artifactsIn(reply.output).findLast((artifact) => artifact.opens)
  if (made && key === state.current && !openedBy.has(reply.id)) void openArtifact(made.id, made.title)
}

// ------------------------------------------------------------ opening chats

export function startNewChat(temporary = false, folderId?: string): void {
  const model = currentChat(state).model
  const chat = {
    ...newChat(state.models.some((m) => m.id === model) && !state.app?.settings.defaultModel ? model : preferredModel(), temporary),
    ...(folderId ? { folderId } : {})
  }
  // Finished chats are cheap to load again; ones still being answered or saved have to stay.
  const open = Object.fromEntries(Object.entries(state.open).filter(([, c]) => c.streaming || c.saveError || c.unsavedModel || saving.has(c.key)))
  if (chat.key !== state.current) closeArtifact() // It belongs to the other chat.
  set({ open: { ...open, [chat.key]: chat }, current: chat.key })
  refresh()
}

const fromServer = (saved: any): Pick<OpenChat, 'id' | 'title' | 'history' | 'model' | 'params'> => {
  const history: History = saved.chat?.history?.messages ? saved.chat.history : tree.emptyHistory()
  const last = tree.thread(history).findLast((m) => m.role === 'assistant')
  // What was picked last, here or elsewhere, also if no message was sent since.
  const picked = [saved.chat?.models].flat().find(Boolean)
  return {
    id: saved.id, title: saved.title, model: picked ?? last?.model ?? '', params: saved.chat?.params,
    history: { currentId: history.currentId ?? null, messages: history.messages }
  }
}

export async function openChat(id: string): Promise<void> {
  const existing = keyOf(id)
  const chat = existing ? state.open[existing]! : { ...newChat(''), id, title: listed(id)?.title ?? 'Chat', loading: true }
  const open = Object.fromEntries(Object.entries(state.open).filter(([, c]) => c.id || c.streaming || c.saveError || saving.has(c.key)))
  if (chat.key !== state.current) closeArtifact()
  set({ open: { ...open, [chat.key]: chat }, current: chat.key })
  await reloadChat(chat.key)
}

/** When the window comes back: catch up with other devices, and finish saves that failed. */
export function catchUp(): void {
  if (state.phase !== 'ready') return
  for (const chat of Object.values(state.open)) if (chat.saveError && !chat.streaming) void save(chat.key)
  void refreshChats()
  refresh()
  saveModels()
  void reloadChat(state.current)
  if (!state.app?.liveId) artifacts.catchUp()
}

/** Picks up changes made in the web page or on another device. */
export async function reloadChat(key: string): Promise<void> {
  const chat = state.open[key]
  // Until a save is done, the server's copy is older than this one.
  if (!chat?.id || chat.streaming || chat.saveError || saving.has(key)) return
  try {
    const saved = await api<any>('GET', `/api/v1/chats/${chat.id}`)
    const now = state.open[key]
    if (!now || now.streaming || saving.has(key) || now.history !== chat.history) return
    const next = fromServer(saved)
    if (next.title === UNNAMED && !now.loading) next.title = now.title
    const same = JSON.stringify(next.history) === JSON.stringify(now.history)
    // A pick from here that this answer may be older than.
    const mine = chat.unsavedModel || now.unsavedModel || now.model !== chat.model
    const model = mine ? now.model : next.model || now.model
    setChat(key, { ...next, history: same ? now.history : next.history, loading: false, loadError: null, model })
    resumeRun(key, saved)
    // It may be newer than our list.
    if (model && !state.models.some((m) => m.id === model)) void loadModels()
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
  void run.finally(() => {
    if (saving.get(key) !== run) return
    saving.delete(key)
    void saveModel(key)
  })
  return run
}

async function saveNow(key: string): Promise<void> {
  let chat = state.open[key]
  if (!chat || chat.temporary) return
  try {
    if (runsReplies()) {
      await saveNew(key)
    } else if (chat.id) {
      const saved = await api<any>('GET', `/api/v1/chats/${chat.id}`)
      chat = state.open[key]!
      const merged = tree.mergeHistories(saved?.chat?.history, chat.history)
      if (Object.keys(merged.messages).length !== Object.keys(chat.history.messages).length) setChat(key, { history: merged })
      // The model is saved when it is picked. By now another device may have picked another one.
      const { models: _, ...changes } = payload(chat, merged)
      await api('POST', `/api/v1/chats/${chat.id}`, { chat: changes })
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
/**
 * Newer servers save replies themselves, so this is only for messages they never got. Whatever they do have is
 * left alone: it may still be changing, and our copy of it may be old.
 */
async function saveNew(key: string): Promise<void> {
  const saved = await findSaved(key)
  const chat = state.open[key]!
  if (!saved) {
    const { id } = await creating(key, (where) =>
      api<{ id: string }>('POST', '/api/v1/chats/new', { ...where, chat: { ...payload(chat, chat.history), title: chat.title } }))
    return setChat(key, { id })
  }
  const theirs: History | undefined = saved.chat?.history
  const messages = Object.fromEntries(Object.entries(chat.history.messages)
    .filter(([id]) => !theirs?.messages?.[id] && id !== chat.streaming?.messageId))
  setChat(key, { id: saved.id, history: tree.mergeHistories(theirs, chat.history) })
  if (Object.keys(messages).length) {
    const currentId = chat.streaming ? chat.history.messages[chat.streaming.messageId]!.parentId : chat.history.currentId
    await api('POST', `/api/v1/chats/${saved.id}`, { chat: { history: { messages, currentId } } })
  }
  resumeRun(key, saved)
}

export const retrySave = (key: string): Promise<void> => save(key)

function payload(chat: OpenChat, history: History) {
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
  // Saved right away: the question is kept even if the reply never comes. Newer servers do that themselves.
  if (!runsReplies()) void save(key)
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

  if (runsReplies() && !withoutTools(state.open[key]!, state)) return startRun(key, reply, history, isFirst)
  const body = await request(key, reply, history, false)
  // Stopped before it was ready.
  if (state.open[key]?.streaming?.messageId === reply.id) window.app.startChat(reply.id, body)
}

/** What to send for a reply. `live` replies are run by the server; the others are streamed back to us directly. */
async function request(key: string, reply: Message, history: History, live: boolean): Promise<Record<string, unknown>> {
  const chat = state.open[key]!
  const messages = tree.thread(history, reply.parentId)
  const settings = state.app!.settings
  const now = new Date()
  const files = tree.documents(messages)
  const searches = state.webSearch
  const [offer, earlier] = await Promise.all([
    checkForMessage(),
    // The server knows a saved chat's earlier messages, and has more of them than we do: what each tool returned.
    tree.buildMessages(live && !chat.temporary ? [] : messages, imageData)
  ])
  // From here on everything about the server is as it just said, or left out.
  const search = webSearchFor(chat, state)
  const images = imagesFor(chat, state)
  const { features, ...tools } = offer ? extras.extrasFor({
    config: state.app!.server!.config, user: state.app!.user, model: state.models.find((m) => m.id === chat.model), offer,
    tools: !withoutTools(chat, state), webSearch: search === 'auto' || (search === 'ask' && searches), images: images === 'auto' || (images === 'ask' && imagesOn(chat, state))
  }) : extras.NO_EXTRAS
  // These are the person's own, so the last ones we know will do.
  const { web } = state
  if (!offer) toast(`Couldn't check what the server allows right now, so this message goes without tools, web search or images${web ? '' : ', and without your settings from the web page'}.`)
  const system = preferences.systemPrompt(chat.params, settings.instructions, web)
  const picks = options.picksToSend(state.picks, state.controls)
  const approval = live ? native.approvalMode(chat.params, offer ? offer.settings : ASK_FIRST) : undefined
  return {
    model: chat.model,
    // Older servers send the reply here, where it is read bit by bit.
    stream: !live || preferences.streams(state.models.find((m) => m.id === chat.model)?.info?.params, chat.params, web),
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...earlier],
    params: {
      ...preferences.paramsFor(chat.params, settings.temperature, web),
      // Older servers only run tools for other apps before the model answers, never when it asks for them.
      ...(runsReplies() ? {} : { function_calling: 'legacy' }),
      ...(approval ? { tool_approval_mode: approval } : {}),
      ...(Object.keys(picks).length ? { model_controls: picks } : {})
    },
    features,
    ...tools,
    ...(files.length ? { files } : {}),
    // Fills in the placeholders of system prompts.
    variables: {
      '{{USER_NAME}}': state.app!.user?.name ?? '',
      '{{USER_EMAIL}}': state.app!.user?.email || 'Unknown',
      '{{USER_LOCATION}}': 'Unknown',
      '{{USER_LANGUAGE}}': navigator.language,
      '{{CURRENT_DATE}}': now.toLocaleDateString('en-CA'),
      '{{CURRENT_TIME}}': now.toLocaleTimeString(),
      '{{CURRENT_DATETIME}}': `${now.toLocaleDateString('en-CA')} ${now.toLocaleTimeString()}`,
      '{{CURRENT_WEEKDAY}}': now.toLocaleDateString('en-US', { weekday: 'long' }),
      '{{CURRENT_TIMEZONE}}': Intl.DateTimeFormat().resolvedOptions().timeZone
    }
  }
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
  const failure = error ?? (draft.error as string | undefined) ?? (empty && !stopped ? 'The model sent back an empty reply.' : undefined)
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
  void checkOptions(failure)
  if (isFirst && !failure && !chat.temporary && draft.text) void nameChat(key)
  if (!failure) announce(chat.title, reply)
}

function announce(title: string, reply: Message): void {
  if (state.app?.settings.notifyWhenDone && !document.hasFocus()) window.app.notify(title, tree.plainText(reply).slice(0, 160))
}

export async function stop(key: string): Promise<void> {
  const streaming = state.open[key]?.streaming
  if (!streaming) return
  if (runs.has(streaming.messageId)) return stopRun(streaming.messageId)
  window.app.stopChat(streaming.messageId)
  finish(streaming.messageId, undefined, true)
}

// ------------------------------------------------ replies run by the server

/**
 * On newer servers a reply belongs to the server: it saves the question, runs the model and its tools, and
 * keeps going if this app closes. Here we follow along, by live events where possible and otherwise by asking
 * for the chat again and again. When the reply ends, the saved copy replaces ours.
 */
interface Run {
  key: string
  /** Temporary chats exist only on the server's side of the live connection, under this name. */
  temporary: string | null
  /** Set once the server has taken on the reply. */
  started: boolean
  timer?: ReturnType<typeof setTimeout>
  checking: boolean
  /** Checks in a row that found nothing running. */
  idle: number
}
const runs = new Map<string, Run>()
/** Replies whose chat is being compacted, for when that chat is opened meanwhile. The saved chat doesn't say so. */
const compacting = new Map<string, native.Item[]>()

function forgetRun(messageId: string): void {
  clearTimeout(runs.get(messageId)?.timer)
  runs.delete(messageId)
}

const streamingOf = (messageId: string): Streaming | null => {
  const run = runs.get(messageId)
  const streaming = run && state.open[run.key]?.streaming
  return streaming?.messageId === messageId ? streaming : null
}
const setStreaming = (messageId: string, patch: Partial<Streaming>): void => {
  const streaming = streamingOf(messageId)
  if (streaming) setChat(runs.get(messageId)!.key, { streaming: { ...streaming, ...patch } })
}

async function startRun(key: string, reply: Message, history: History, isFirst: boolean): Promise<void> {
  const messageId = reply.id
  replies.delete(messageId)
  const temporary = state.open[key]!.temporary ? `temporary:${state.app!.liveId}` : null
  const run: Run = { key, temporary, started: false, checking: false, idle: 0 }
  // Before anything that takes time, so that Stop waits for the server to have the question.
  runs.set(messageId, run)
  try {
    const body = await request(key, reply, history, true)
    if (temporary && temporary !== `temporary:${state.app?.liveId}`) throw new Error('Lost the connection to the server. Try again.')
    if (!temporary) await saveMissing(key)
    if (!runs.has(messageId)) return
    const chat = state.open[key]!
    const { childrenIds: _, ...question } = chat.history.messages[chat.history.messages[messageId]!.parentId!]!
    const started = await creating(key, (where) => api<{ chat_id?: string }>('POST', '/api/chat/completions', {
      ...body,
      ...where,
      id: messageId,
      // Any name will do for the server to run its built-in tools. A real one also lets them ask questions.
      session_id: state.app!.liveId ?? crypto.randomUUID(),
      parent_id: question.parentId,
      user_message: question,
      ...(temporary ?? chat.id ? { chat_id: temporary ?? chat.id } : {}),
      background_tasks: { title_generation: isFirst && !temporary, tags_generation: isFirst && !temporary, follow_up_generation: false }
    }))
    if (!temporary && !started?.chat_id) throw new Error("The server didn't start a reply.")
    if (!runs.has(messageId)) return
    begun(messageId, started?.chat_id)
  } catch (e) {
    const arrived = e instanceof RequestError && e.unsure ? await arrivedAnyway(messageId).catch(() => null) : null
    if (!runs.has(messageId)) return
    if (arrived) begun(messageId, arrived)
    else fail(messageId, message(e))
  }
}

/** The server has taken on the reply. */
function begun(messageId: string, chatId?: string): void {
  const run = runs.get(messageId)!
  run.started = true
  if (!run.temporary) {
    setChat(run.key, { id: chatId! })
    void refreshChats()
  }
  if (streamingOf(messageId)?.stopping) void stopRun(messageId)
  void saveModel(run.key)
  void check(messageId)
}

/** The chat a reply is in, if the server got the request for it even though its answer never reached us. */
async function arrivedAnyway(messageId: string): Promise<string | null> {
  for (const delay of [0, 1000]) {
    await new Promise((resolve) => setTimeout(resolve, delay))
    const run = runs.get(messageId)
    if (!run) return null
    if (run.temporary) {
      const { run_ids } = await api<{ run_ids: string[] }>(
        'POST', `/api/v1/chats/${run.temporary}/runs/resume`, { session_id: state.app!.liveId })
      if (run_ids.length) return run.temporary
    } else {
      const saved = await findSaved(run.key, messageId)
      if (saved?.chat.history.messages[messageId]) return saved.id
    }
  }
  return null
}

/** The server's copy of a chat. Where we never learned its ID, it is known by the messages in it. */
async function findSaved(key: string, messageId?: string): Promise<any> {
  const { id, history } = state.open[key]!
  if (id) return api('GET', `/api/v1/chats/${id}`)
  const ours = messageId ? [messageId] : Object.keys(history.messages)
  for (const item of (await api<ChatItem[]>('GET', '/api/v1/chats/?page=1&include_folders=true')).slice(0, 8)) {
    const saved = await api<any>('GET', `/api/v1/chats/${item.id}`)
    if (ours.some((message) => saved.chat?.history?.messages?.[message])) return saved
  }
  return null
}

/** The server can only add to messages it has, so any that failed to save go first. */
async function saveMissing(key: string): Promise<void> {
  const { id, saveError, history } = state.open[key]!
  if (saving.has(key)) await saving.get(key)
  if (saveError || (!id && Object.keys(history.messages).length > 2)) await save(key)
  const error = state.open[key]?.saveError
  if (error) throw new Error(error)
}

/** Ends a reply the server never took on, so it has to be saved from here. */
function fail(messageId: string, error: string): void {
  const run = runs.get(messageId)
  const streaming = streamingOf(messageId)
  forgetRun(messageId)
  if (!run || !streaming) return
  const { history, temporary } = state.open[run.key]!
  const reply = { ...native.draftMessage(history.messages[messageId]!, streaming.draft), done: true, error: { content: error } }
  setChat(run.key, { streaming: null, history: { ...history, messages: { ...history.messages, [messageId]: reply } } })
  void checkOptions(error)
  if (!temporary) void save(run.key)
}

/** Takes the server's copy of a finished chat. */
function complete(messageId: string, saved: any): void {
  const run = runs.get(messageId)
  const chat = run && state.open[run.key]
  forgetRun(messageId)
  if (!run || !chat) return
  const next = fromServer(saved)
  const history = tree.mergeHistories(next.history, chat.history)
  setChat(run.key, { streaming: null, history, title: next.title === UNNAMED ? chat.title : next.title, saveError: null })
  const reply = history.messages[messageId]!
  showArtifact(run.key, reply)
  void checkOptions(reply.error)
  if (!reply.error && !chat.streaming?.stopping) announce(state.open[run.key]!.title, reply)
  void refreshChats()
  // The server names a new chat, and may let functions rework the reply, just after this.
  if (!state.app?.liveId) for (const delay of [2000, 8000]) setTimeout(() => { void refreshChats(); void reloadChat(run.key) }, delay)
}

/** Ends a reply in a temporary chat, of which there is no copy but ours. */
function completeTemporary(messageId: string, error?: string): void {
  const run = runs.get(messageId)
  const streaming = streamingOf(messageId)
  forgetRun(messageId)
  if (!run || !streaming) return
  const { history, title } = state.open[run.key]!
  const failure = streaming.draft.error ?? error
  const reply = { ...native.draftMessage(history.messages[messageId]!, streaming.draft), done: true, ...(failure ? { error: { content: errorMessage(failure, 'The model returned an error.') } } : {}) }
  setChat(run.key, { streaming: null, history: { ...history, messages: { ...history.messages, [messageId]: reply } } })
  void checkOptions(failure)
  if (!failure && !streaming.stopping) announce(title, reply)
}

/** Compares notes with the server: the way to follow without live events, and to make up for lost ones. */
async function check(messageId: string): Promise<void> {
  const run = runs.get(messageId)
  if (!run?.started || run.checking) return
  clearTimeout(run.timer)
  run.checking = true
  try {
    if (run.temporary) await checkTemporary(messageId, run)
    else await checkSaved(messageId, run)
  } catch (e) {
    if (e instanceof RequestError && e.status === 404) fail(messageId, message(e))
    // Otherwise we're offline or the server is busy. The reply carries on without us.
  } finally {
    run.checking = false
  }
  if (!runs.has(messageId)) return
  const urgent = streamingOf(messageId)?.draft.ended
  run.timer = setTimeout(() => check(messageId), urgent ? 250 : state.app?.liveId && !run.idle ? 8000 : 800)
}

async function checkSaved(messageId: string, run: Run): Promise<void> {
  const { id } = state.open[run.key]!
  const saved = await api<any>('GET', `/api/v1/chats/${id}`)
  const streaming = streamingOf(messageId)
  if (!streaming) return
  const reply: Message | undefined = saved.chat?.history?.messages?.[messageId]
  if (reply && reply.done !== false) return complete(messageId, saved)
  if (reply?.output) {
    const sequence: number | undefined = saved.stream_sequences?.[messageId]
    if (!state.app?.liveId || streaming.draft.held || (sequence ?? 0) > (streaming.draft.sequence ?? 0)) {
      setStreaming(messageId, { draft: { ...native.applySnapshot(streaming.draft, reply.output as native.Item[], sequence), sources: reply.sources ?? streaming.draft.sources } })
    }
  }
  if (reply && native.pendingQuestion(reply.output)) { run.idle = 0; return }
  run.idle = await running(id!) ? 0 : run.idle + 1
  if (run.idle < 4) return
  if (!reply) return fail(messageId, "The server didn't keep this reply.")
  // Nothing is working on it any more, as after a server restart. This closes it off with what there is.
  toast('The server stopped before this reply was finished.')
  await api('POST', `/api/v1/chats/${id}/runs/cancel`)
}

const running = async (chatId: string): Promise<boolean> =>
  (await api<{ run_ids?: string[] }>('GET', `/api/v1/chats/${chatId}/runs`)).run_ids?.length !== 0

async function checkTemporary(messageId: string, run: Run): Promise<void> {
  if (streamingOf(messageId)?.draft.ended) return completeTemporary(messageId)
  if (!state.app?.liveId) return
  const { run_ids, streams } = await api<{ run_ids: string[]; streams: any[] }>(
    'POST', `/api/v1/chats/${run.temporary}/runs/resume`, { session_id: state.app.liveId })
  const streaming = streamingOf(messageId)
  if (!streaming) return
  const stream = streams.find((s) => s.message_id === messageId)
  if (stream && (streaming.draft.held || (stream.sequence ?? 0) > (streaming.draft.sequence ?? 0))) {
    setStreaming(messageId, { draft: native.applySnapshot(streaming.draft, stream.output, stream.sequence) })
  }
  run.idle = run_ids.length ? 0 : run.idle + 1
  if (run.idle >= 3) completeTemporary(messageId, 'The connection was lost before the end of this reply.')
}

/** Picks up a reply that is still being written, or waiting for an answer, in a chat that was just loaded. */
function resumeRun(key: string, saved: any): void {
  const chat = state.open[key]!
  const last = tree.thread(chat.history).at(-1)
  if (!runsReplies() || chat.streaming || last?.role !== 'assistant' || last.done !== false) return
  if (saved.run_ids && !saved.run_ids.length && !native.pendingQuestion(last.output)) return
  runs.set(last.id, { key, temporary: null, started: true, checking: false, idle: 0 })
  const output = last.output as native.Item[] | undefined
  setChat(key, { streaming: {
    messageId: last.id, startedAt: last.timestamp * 1000,
    draft: { ...tree.emptyDraft(), output: output?.length ? output : compacting.get(last.id) ?? output, sequence: saved.stream_sequences?.[last.id], sources: last.sources ?? [] }
  } })
  void check(last.id)
}

async function stopRun(messageId: string): Promise<void> {
  const run = runs.get(messageId)!
  setStreaming(messageId, { stopping: true, question: undefined })
  // Sent as soon as the server has it.
  if (!run.started) return
  try {
    await api('POST', `/api/v1/chats/${run.temporary ?? state.open[run.key]!.id}/runs/cancel`)
    await check(messageId)
  } catch (e) {
    setStreaming(messageId, { stopping: false })
    toast(`Couldn't stop the reply. ${message(e)}`)
  }
}

/** Sends the person's answer to a question that is holding up a reply. `null` means no. */
export async function answerQuestion(messageId: string, question: Question, value: unknown): Promise<void> {
  const run = runs.get(messageId)
  if (!run) return
  const answers = value as Record<string, unknown> | null
  if (question.ack !== undefined) {
    setStreaming(messageId, { question: undefined })
    window.app.answerLive(question.ack, question.kind === 'choose'
      ? answers ? { status: 'answered', answers } : { status: 'cancelled', answers: {} }
      : question.kind === 'allow' ? value !== null : value ?? false)
    return
  }
  try {
    await api('POST', `/api/v1/chats/${state.open[run.key]!.id}/messages/${messageId}/resolve`, {
      call_id: question.id, ...(value === null ? { action: 'reject' } : question.kind === 'choose' ? { action: 'answer', answers } : { action: 'approve' })
    })
  } catch (e) {
    toast(`Couldn't send that. ${message(e)}`)
  }
  await check(messageId)
}

let listTimer: ReturnType<typeof setTimeout> | undefined

function receiveLive({ id, events }: Live): void {
  if (id !== undefined) {
    if (state.app) set({ app: { ...state.app, liveId: id } })
    compacting.clear()
    // Catch up on whatever was missed.
    for (const messageId of runs.keys()) void check(messageId)
    if (id) { artifacts.catchUp(); saveModels() }
  }
  const drafts = new Map<string, Draft>()
  for (const event of events ?? []) {
    if (artifacts.live(event)) continue
    if (event.data.type === 'chat:tab:open') showPage(event)
    const { message_id: messageId = '' } = event
    const streaming = streamingOf(messageId)
    const run = runs.get(messageId)
    // The first event can name a new chat before the request that made it returns, or if it never does.
    if (run && !run.temporary && event.chat_id && !state.open[run.key]?.id) setChat(run.key, { id: event.chat_id })
    if (event.ack !== undefined) ask(messageId, event)
    else if (streaming) drafts.set(messageId, native.applyLive(drafts.get(messageId) ?? streaming.draft, event.data))
    const { output } = event.data.data ?? {}
    if (native.isCompacting(output)) compacting.set(messageId, output)
    else if (Array.isArray(output)) compacting.delete(messageId)
    if (streaming && event.data.type === 'request:interaction:done') setStreaming(messageId, { question: undefined })
    aside(event)
  }
  for (const [messageId, draft] of drafts) {
    setStreaming(messageId, { draft })
    if (draft.ended || draft.held) void check(messageId)
  }
}

/** Events about a chat as a whole. */
function aside({ chat_id: chatId, data: { type, data } }: LiveEvent): void {
  const key = chatId ? keyOf(chatId) : undefined
  if (type === 'chat:title' && typeof data === 'string') {
    if (key) setChat(key, { title: data })
  } else if (type === 'chat:active') {
    // Also how a reply started in the web page shows up here while the chat is open.
    if (key) void reloadChat(key)
  } else if (type !== 'chat:list') {
    return
  }
  clearTimeout(listTimer)
  listTimer = setTimeout(refreshChats, 300)
}

function ask(messageId: string, event: LiveEvent): void {
  const question = native.liveQuestion(event)
  if (question && streamingOf(messageId)) setStreaming(messageId, { question })
  // For the web page only, such as running code in it. An answer keeps the tool from waiting for one.
  else window.app.answerLive(event.ack!, { error: 'This app does not support that.' })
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
      `## ${m.role === 'user' ? 'You' : modelNameOf(state, m)}\n\n${tree.plainText(m)}`).join('\n\n')
    if (await window.app.saveText(`${title}.md`, `# ${title}\n\n${body}\n`)) toast('Chat exported.')
  } catch (e) {
    toast(`Couldn't export the chat. ${message(e)}`)
  }
}
