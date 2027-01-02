import { useSyncExternalStore } from 'react'
import { artifactsIn, cameFrom, chatsAround, goesOnAfter, openedPage, whyNoArtifacts, type Artifact, type MadeArtifact } from '../../../shared/artifacts'
import * as tree from '../../../shared/chat'
import type { Attachment, Draft, History, Message } from '../../../shared/chat'
import * as code from '../../../shared/code'
import type { Machine, Place } from '../../../shared/code'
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
import type { AppState, ChatEvent, HandOver, Live, ServerConfig, Settings, User } from '../../../shared/types'
import { artifactPanel, type OpenArtifact } from './artifacts'
import { anyOnlyHere, isOnlyHere, makeReady } from './files'
import { isPhone } from './platform'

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
  created_at?: number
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
  /** Where its agent works, if this is one of the chats in Code. */
  code?: Place
  /** The section to start a new chat in. Once the chat is saved, the server knows where it is. */
  folderId?: string
  /** Whether its messages make images, where that takes a button. Until someone uses it, the model's settings decide. */
  images?: boolean
  /** The chat's settings from the web page. */
  params?: Record<string, unknown>
  /** What the model is working through, or was the last time. */
  tasks?: native.Task[]
  /** The reply being written, if any. */
  streaming: Streaming | null
}

/** A file in the message box. It is `ready` once it has been read or uploaded. */
export interface Pending { key: string; name: string; image: boolean; ready: Attachment | null }
/** What is in a chat's message box. While it is `sending`, pictures that were only on this computer are on their way. */
export interface Unsent { text: string; files: Pending[]; sending?: boolean }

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
  /** Whether the server has said which there are. */
  modelsKnown: boolean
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
  /** The folder that keeps the chats in Code, which isn't among the sections. Null if there is none yet. */
  codeFolder: Folder | null
  /** By ID, that folder and every one inside it, which only the web page can make. Their chats are all in Code. */
  codeFolders: string[]
  /** The machines this person may use, once Code has asked. */
  machines: Machine[] | null
  /** Why Code can't be used, if so. */
  codeError: string | null
  /** What the agents on a machine can use, by the path it was asked for with. */
  agents: Record<string, { models: Model[]; error?: string }>
  /** By folder ID, for sections that have been opened. */
  folderChats: Record<string, SectionChats>
  /** Whether the lists are what the server has, and not just empty yet. */
  chatsKnown: boolean
  chatsError: string | null
  current: string
  open: Record<string, OpenChat>
  /** By key, what was being typed in each open chat, so switching away and back doesn't lose it. */
  unsent: Record<string, Unsent>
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
  phase: 'loading', app: null, notice: null, models: [], modelsKnown: false, modelsError: null, controls: {}, picks: {},
  pinned: [], chats: [], moreChats: false, folders: null, codeFolder: null, codeFolders: [], machines: null, codeError: null, agents: {}, folderChats: {},
  chatsKnown: false, chatsError: null, current: first.key, open: { [first.key]: first }, unsent: {}, webSearch: false, web: null, tools: [], notNow: [], toast: null, artifact: null, artifactList: false, links: {}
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

const NOTHING: Unsent = { text: '', files: [] }
export const unsentIn = (key: string, s: State): Unsent => s.unsent[key] ?? NOTHING
/** Uploads come in here too, whichever chat is in view by then. */
export function setUnsent(key: string, patch: Partial<Unsent> | ((now: Unsent) => Partial<Unsent>)): void {
  if (!state.open[key]) return
  const now = unsentIn(key, state)
  const next = { ...now, ...(typeof patch === 'function' ? patch(now) : patch) }
  const { [key]: _, ...others } = state.unsent
  set({ unsent: next.text || next.files.length ? { ...others, [key]: next } : others })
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

/**
 * This is the small window for a quick question. It has a store of its own, so the two windows know of each other's
 * chats only through the server. It shows no lists and no artifacts.
 */
let isQuick = false

export async function start(quick = false): Promise<void> {
  isQuick = quick
  window.app.onHandOver(takeOver)
  window.app.onSettings((settings) => { if (state.app) set({ app: { ...state.app, settings } }) })
  window.app.onChat(receive)
  window.app.onLive(receiveLive)
  window.app.onSignedOut((notice) => leave(notice))
  window.app.onArtifact((news) => void artifacts.news(news))
  window.app.onUpdates((updates) => { if (state.app) set({ app: { ...state.app, updates } }) })
  const app = await window.app.state()
  if (isPhone && !app.serverUrl) localStorage.removeItem(IN_VIEW) // Nobody has been here before.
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
  if (isPhone) goBack()
  await Promise.all([checkServer(), refreshChats()])
}

function leave(notice: string | null): void {
  signedInAt = ++asked
  for (const id of runs.keys()) forgetRun(id)
  unsavedPicks = []
  savedPicks = {}
  openedHere.clear()
  openedBy.clear()
  chatOf.clear()
  otherView = null
  codeRequest++
  images.clear() // The next person may not be allowed to see them.
  closeArtifact()
  const blank = newChat('')
  set({
    phase: 'sign-in', notice, models: [], modelsKnown: false, modelsError: null, controls: {}, picks: {}, pinned: [], chats: [], chatsKnown: false, chatsError: null,
    folders: null, codeFolder: null, codeFolders: [], machines: null, codeError: null, agents: {}, folderChats: {},
    current: blank.key, open: { [blank.key]: blank }, unsent: {}, app: state.app && { ...state.app, user: null }, webSearch: false, web: null, tools: [], notNow: [], links: {}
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
  return allowed ? native.searchMode(s.app?.server?.config, modelOf(chat, s)?.info, callingFor(chat, s)) : 'off'
}

/** Whether the server runs the whole reply itself, tools and saving included. */
const runsReplies = (s: State = state): boolean => native.runsReplies(s.app?.server?.config.version)
/** Newer servers only give a temporary chat its tools over the live connection, which needs a full sign-in. */
export const withoutTools = (chat: OpenChat, s: State): boolean => chat.temporary && runsReplies(s) && !s.app?.liveId

/**
 * Whether pictures are uploaded, so that the model's tools can use them. Older servers and temporary chats get them
 * inside the message, and so do people who may not upload files.
 */
export function uploadsPictures(chat: OpenChat, s: State): boolean {
  const user = s.app?.user
  return !!chat.code || (runsReplies(s) && !chat.temporary && (user?.role === 'admin' || user?.permissions?.chat?.file_upload !== false))
}

export const setWebSearch = (on: boolean): void => set({ webSearch: on })

/**
 * Whether a chat can make images: whenever the model sees fit, only if the user asks for it, or not at all. With
 * legacy tool calling the server makes one for every single message, so there it takes a button.
 */
export function imagesFor(chat: OpenChat, s: State): 'off' | 'ask' | 'auto' {
  const info = modelOf(chat, s)?.info
  if (withoutTools(chat, s) || !extras.allows('image_generation', s.app?.server?.config, s.app?.user, info)) return 'off'
  return native.callsTools(s.app?.server?.config.version, info, callingFor(chat, s)) ? 'auto' : 'ask'
}
/** Whether the Image button is on, where there is one. */
export const imagesOn = (chat: OpenChat, s: State): boolean =>
  chat.images ?? extras.onByDefault('image_generation', modelOf(chat, s)?.info)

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

const toModel = (m: any): Model => ({
  id: m.id,
  name: m.name || m.id,
  description: m.info?.meta?.description ?? '',
  filters: (m.filters ?? []).map((filter: { id: string }) => filter.id),
  controls: options.controlsOf(m),
  info: m.info
})

const NO_MODELS: Model[] = []
/** The models a chat can use. In Code those are the agents on its machine, and never the server's own. */
export const modelsFor = (chat: OpenChat, s: State): Model[] =>
  chat.code ? s.agents[code.agentsPath(chat.code)]?.models ?? NO_MODELS : s.models
export const modelOf = (chat: OpenChat, s: State): Model | undefined => modelsFor(chat, s).find((m) => m.id === chat.model)
/** Whether its model can look at pictures. Like the web page, this goes by the model's settings, where it is on unless switched off. */
export const seesPictures = (chat: OpenChat, s: State): boolean => {
  const model = modelOf(chat, s)
  return !!model && model.info?.meta?.capabilities?.vision !== false
}

function showModels({ data }: { data: any[] }): void {
  const controls = Object.fromEntries((data ?? []).map((m) => [m.id, options.controlsOf(m)]))
  const models = (data ?? []).filter((m) => !m.info?.meta?.hidden).map(toModel)
  set({ models, controls, modelsKnown: true, modelsError: null })
  const chat = currentChat(state)
  if (!chat.code && !models.some((m) => m.id === chat.model) && !chat.id && !chat.streaming) setChat(chat.key, { model: preferredModel() })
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

/** The choices on offer for the models a chat can use. */
const controlsFor = (chat: OpenChat): Record<string, Controls> =>
  chat.code ? Object.fromEntries(modelsFor(chat, state).map((m) => [m.id, m.controls])) : state.controls

/**
 * An option can be taken away while it is still on offer here. The question stays in the chat; with the models
 * loaded again, the choice is back to the default and Try again works.
 */
async function checkOptions(key: string, error: unknown): Promise<void> {
  const chat = state.open[key]
  if (!chat || !options.optionGone(error)) return
  const picked = (): string => JSON.stringify(options.picksToSend(state.picks, controlsFor(chat)))
  const sent = picked()
  await (chat.code ? loadAgents(chat.code) : loadModels())
  toast(picked() === sent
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
  if (changes || isQuick) return
  const request = ++listRequest
  const pages = Math.max(1, Math.ceil(state.chats.length / PAGE))
  try {
    const sections = await loadFolders()
    if (request !== listRequest) return
    // Shown ahead of the chats, but not the other way around: chats leave the main list only if they have a section.
    if (sections && state.folders) set({ folders: sections })
    const { codeFolders } = state
    const inView = [...opened(sections).map(({ id }) => id), ...(currentChat(state).code ? codeFolders : [])]
    const [pinned, inSections, ...loaded] = await Promise.all([
      api<ChatItem[]>('GET', '/api/v1/chats/pinned').catch(() => []).then((items) => withoutCode(items, 'pinned:true')),
      Promise.all(inView.map(async (id) => [id, await loadSection(id)] as const)),
      ...Array.from({ length: pages }, (_, i) => api<ChatItem[]>('GET', listPath(i + 1, sections)))
    ])
    if (request !== listRequest) return
    set({
      folders: sections,
      // The list in Code stays while it is out of sight, to be there at once the next time.
      folderChats: Object.fromEntries([...Object.entries(state.folderChats).filter(([id]) => codeFolders.includes(id)), ...inSections]),
      pinned: pinned.map(named), chats: unique(loaded.flat()).map(named), moreChats: loaded.at(-1)!.length >= PAGE, chatsKnown: true, chatsError: null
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
    const before = state.chats.length
    // Chats that are new or were used on another device push the others down, so a page can have only ones we know.
    const seen = new Set<string>()
    for (let page = Math.floor(before / PAGE) + 1; state.moreChats && state.chats.length === before; page++) {
      const items = await api<ChatItem[]>('GET', listPath(page, state.folders))
      if (request !== listRequest) return
      // A page with nothing but what the ones before it had doesn't lead anywhere.
      const goesOn = items.some((item) => !seen.has(item.id))
      for (const item of items) seen.add(item.id)
      set({ chats: unique([...state.chats, ...items.map(named)]), moreChats: goesOn && items.length >= PAGE })
    }
  } catch (e) {
    toast(message(e))
  } finally {
    loadingMore = false
  }
}

const search = (text: string): Promise<ChatItem[]> =>
  api<ChatItem[]>('GET', `/api/v1/chats/search?text=${encodeURIComponent(text)}&page=1`)
/** The server searches only this folder if the text says so. */
const IN_CODE = `folder:${code.CODE_FOLDER.toLowerCase()}`

/** Searches the chats in Code, or all the others. */
export async function searchChats(text: string): Promise<ChatItem[]> {
  if (currentChat(state).code) return state.codeFolder ? search(`${text} ${IN_CODE}`) : []
  return withoutCode(await search(text), text)
}

/** Takes the chats in Code out of what the server found, as it doesn't say where a chat is. */
async function withoutCode(items: ChatItem[], text: string): Promise<ChatItem[]> {
  // The search goes by name alone, so it is no help if a section has the same one, or if the text names a folder itself.
  const unclear = !state.codeFolder || state.folders?.some((f) => code.isCodeName(f.name)) || /(^|\s)folder:/i.test(text)
  if (!items.length || unclear) return items
  const inCode = new Set((await search(`${text} ${IN_CODE}`).catch(() => [])).map((item) => item.id))
  return items.filter((item) => !inCode.has(item.id))
}

/** Changes every list a chat can be in. */
const inLists = (change: (items: ChatItem[]) => ChatItem[]): Pick<State, 'chats' | 'pinned' | 'folderChats'> => ({
  chats: change(state.chats), pinned: change(state.pinned),
  folderChats: Object.fromEntries(Object.entries(state.folderChats).map(([id, list]) => [id, { ...list, items: change(list.items) }]))
})
export const listed = (id: string, s = state): ChatItem | undefined =>
  [s.pinned, s.chats, ...Object.values(s.folderChats).map((list) => list.items)].flat().find((item) => item.id === id)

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
  if (otherView?.id === id) otherView = null
  const key = keyOf(id)
  if (!key) return
  const run = state.open[key]!.streaming?.messageId
  if (run) forgetRun(run)
  if (state.current === key) startNewChat()
  const { [key]: _gone, ...open } = state.open
  const { [key]: _unsent, ...unsent } = state.unsent
  set({ open, unsent })
}

// ---------------------------------------------------------------- sections

const SECTION_PAGE = 10

/**
 * Sections opened or closed here that the server won't remember, because someone else shared them.
 * Forgotten when the app closes.
 */
const openedHere = new Map<string, boolean>()

/** The user's folders, or null if the server has none for them. The one for Code is kept apart. */
async function loadFolders(): Promise<Folder[] | null> {
  if (!folders.hasFolders(state.app?.server?.config, state.app?.user)) return null
  try {
    const all = await api<(Folder & { machine_id?: string | null })[]>('GET', '/api/v1/folders/')
    const { code: codeFolder, inside: codeFolders, others } = code.splitFolders(all.map(({ id, name, user_id, parent_id, is_expanded, write_access, machine_id, directory }) =>
      ({ id, name, user_id, parent_id, is_expanded: openedHere.get(id) ?? is_expanded, write_access, machine: machine_id, directory })), state.app?.user)
    if (JSON.stringify([codeFolder, codeFolders]) !== JSON.stringify([state.codeFolder, state.codeFolders])) set({ codeFolder, codeFolders })
    return others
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

/** The chats in Code, from all of its folders, as one list. */
export function codeChats({ codeFolders, folderChats }: Pick<State, 'codeFolders' | 'folderChats'>): SectionChats {
  const lists = codeFolders.flatMap((id) => folderChats[id] ?? [])
  // A folder with more to load may have some that belong in between. What is older than its last one waits for those.
  const since = Math.max(...lists.map(({ items, more }) => (more ? items.at(-1)?.updated_at ?? -Infinity : -Infinity)))
  return {
    items: unique(lists.flatMap(({ items }) => items)).filter((item) => item.updated_at >= since).sort((a, b) => b.updated_at - a.updated_at),
    pages: 1, more: lists.some(({ more }) => more), error: lists.find(({ error }) => error)?.error
  }
}

export async function loadMoreInCode(): Promise<void> {
  const more = Object.entries(state.folderChats).filter(([id, list]) => state.codeFolders.includes(id) && list.more && !list.error)
  set({ folderChats: { ...state.folderChats, ...Object.fromEntries(more.map(([id, list]) => [id, { ...list, pages: list.pages + 1 }])) } })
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

/** A section with this name would vanish from the list, along with its chats. */
function isTaken(name: string): boolean {
  if (code.isCodeName(name)) toast(`"${name}" is the name of the folder for the chats in Code. Pick another one.`)
  return code.isCodeName(name)
}

export async function createSection(name: string): Promise<void> {
  name = name.trim()
  if (name && !isTaken(name)) await change("Couldn't add the section.", () => api('POST', '/api/v1/folders/', { name }))
}

export async function renameSection(id: string, name: string): Promise<void> {
  name = name.trim()
  if (!name || isTaken(name)) return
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
  const chat = state.open[key]!
  if (chat.code && !chat.id) return creatingInCode(request)
  const folder = sectionFor(chat, state)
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

// -------------------------------------------------------------------- code

/** The chat that was open before Code was, or the one in Code before it was left. */
let otherView: { key: string; id: string | null } | null = null
/** Goes up when an answer that is still on its way can no longer be used. */
let codeRequest = 0

/** Nothing was asked in it yet, so where it works can still change. */
const isBlank = (chat: OpenChat): boolean => !chat.id && !Object.keys(chat.history.messages).length

/** Opens Code, or goes back to the other chats. Each has its own list, and its own open chat. */
export function showCode(on: boolean): void {
  const from = currentChat(state)
  if (!!from.code === on) return
  const back = otherView
  otherView = { key: from.key, id: from.id }
  const chat = back ? state.open[back.key] : undefined
  const id = chat?.id ?? back?.id
  if (id) void openChat(id, on)
  else if (chat) {
    closeArtifact()
    set({ current: chat.key })
    if (on) void loadCode()
  } else beginChat({ code: on })
  void refreshChats()
}

/** Finds out which machine and which agents there are, and sets up the chat in view if it is a new one. */
export async function loadCode(): Promise<void> {
  const request = ++codeRequest
  try {
    const why = code.whyNoCode(state.app?.server?.config, state.app?.user)
    if (why) throw new Error(why)
    const [machines, sections] = await Promise.all([api<Machine[]>('GET', '/api/v1/machines/'), loadFolders()])
    if (request !== codeRequest) return
    if (!sections) throw new Error(code.FOLDERS_OFF)
    set({ machines: machines ?? [], codeError: null })
  } catch (e) {
    // What is known stays if the server just didn't answer.
    if (request !== codeRequest || (state.machines && e instanceof RequestError && e.unsure)) return
    return set({ codeError: e instanceof RequestError && e.status === 404 ? 'This server has no machines to run Code on. It needs Open WebUI 0.14.3 or newer.' : message(e) })
  }
  settle()
  const place = currentChat(state).code
  if (place) await loadAgents(place)
}

/** Puts a new chat on the machine for Code. One that was sent stays where it is. */
function settle(): void {
  const chat = currentChat(state)
  if (chat.code && isBlank(chat) && state.machines) setChat(chat.key, { code: code.placeFor(state.machines, state.codeFolder) ?? code.NOWHERE })
}

async function loadAgents(place: Place): Promise<void> {
  if (!state.machines?.some((machine) => machine.id === place.machine)) return
  const path = code.agentsPath(place)
  const since = signedInAt
  try {
    await fresh<{ data: any[] }>(path, ({ data }) => {
      set({ agents: { ...state.agents, [path]: { models: (data ?? []).filter(code.isAgent).map(toModel) } } })
    })
  } catch (e) {
    if (since === signedInAt) set({ agents: { ...state.agents, [path]: { models: state.agents[path]?.models ?? [], error: message(e) } } })
  }
  const chat = currentChat(state)
  // Without the agent there is no model, rather than another one.
  if (chat.code && isBlank(chat) && !modelOf(chat, state)) setChat(chat.key, { model: codeModel(chat.code) })
}

const codeModel = (place: Place): string =>
  state.agents[code.agentsPath(place)]?.models.find((m) => m.name === code.CODE_MODEL)?.id ?? ''

export type CodeStatus =
  | { kind: 'ready' | 'loading' }
  /** Several machines, and none was chosen. `gone` if the one that was is no longer there. */
  | { kind: 'choose'; gone: boolean }
  /** `models` if the machine works, so that another model would do. */
  | { kind: 'problem'; text: string; models?: boolean }

/** Whether a chat in Code can be used now, and what is wrong if not. */
export function codeStatus(chat: OpenChat, s: State): CodeStatus {
  if (chat.loading) return { kind: 'loading' }
  if (s.codeError) return { kind: 'problem', text: s.codeError }
  if (!s.machines) return { kind: 'loading' }
  const place = chat.code!
  const machine = s.machines.find(({ id }) => id === place.machine)
  if (!machine && isBlank(chat)) {
    return s.machines.length
      ? { kind: 'choose', gone: !!s.codeFolder?.machine }
      : { kind: 'problem', text: 'There is no machine to run Code on. In Open WebUI, add one under Integrations > Machines.' }
  }
  if (!machine) return { kind: 'problem', text: place.machine ? "The machine that this chat runs on isn't available." : "This chat doesn't run on a machine, so it can't go on in Code." }
  const found = s.agents[code.agentsPath(place)]
  if (!found) return { kind: 'loading' }
  if (!found.models.length) return { kind: 'problem', text: `${machine.name || 'The machine'} isn't answering, or OpenCode isn't running on it.${found.error ? ` ${found.error}` : ''}` }
  if (!modelOf(chat, s)) return { kind: 'problem', text: `${codeModelName(chat)} isn't available on ${machine.name || 'the machine'}.`, models: true }
  return { kind: 'ready' }
}

/** What to call a chat's model when the machine doesn't have it. Its ID isn't meant for reading. */
export const codeModelName = (chat: OpenChat): string => chat.model
  ? Object.values(chat.history.messages).find((m) => m.model === chat.model && m.modelName)?.modelName ?? 'The model of this chat'
  : code.CODE_MODEL

/** Whether a chat has a model that can answer. */
export const usable = (chat: OpenChat, s: State): boolean => (chat.code ? codeStatus(chat, s).kind === 'ready' : !!modelOf(chat, s))

/** Never sends a chat in Code anywhere else, and says why if it can't be sent. */
function ready(chat: OpenChat): boolean {
  const status = chat.code ? codeStatus(chat, state) : null
  if (!status || status.kind === 'ready') return true
  toast(status.kind === 'problem' ? status.text : status.kind === 'choose' ? 'Choose a machine for Code first.' : 'Still connecting to the machine. Try again in a moment.')
  return false
}

/** Remembered with the folder, so that every computer goes by it. Chats that were already sent stay on their machine. */
export async function chooseMachine(machine: string): Promise<void> {
  try {
    await api('POST', folders.folderPath(await codeFolderId(), '/update'), { data: { machine_id: machine, working_directory: code.WORKSPACE } })
  } catch (e) {
    toast(`Couldn't save that choice. ${message(e)}`)
  }
  await loadCode()
}

/** The folder for Code, which is made when it is first needed. */
async function codeFolderId(): Promise<string> {
  if (!await loadFolders()) throw new Error(code.FOLDERS_OFF)
  if (!state.codeFolder) {
    try {
      await api('POST', '/api/v1/folders/', { name: code.CODE_FOLDER })
    } catch (e) {
      // Another computer may have been quicker.
      if (!(e instanceof RequestError) || e.status !== 400) throw e
    }
    await loadFolders()
  }
  if (!state.codeFolder) throw new Error('The server has no folder for the chats in Code.')
  return state.codeFolder.id
}

/** Unlike a section, the folder isn't left out if it is gone: the chat would end up among the others. */
async function creatingInCode<T>(request: (where: { folder_id?: string }) => Promise<T>): Promise<T> {
  const folder_id = await codeFolderId()
  try {
    return await request({ folder_id })
  } catch (e) {
    if (!(e instanceof RequestError) || e.status !== 404) throw e
    const now = await codeFolderId()
    if (now === folder_id) throw e
    return request({ folder_id: now })
  }
}

/**
 * The server takes an agent to its folder only along with a new chat. In a chat that was saved without one, as when
 * the machine was off, or where the first message is asked again, it would start in the machine's own folder.
 */
async function enterDirectory({ machine, directory }: Place, chatId: string, before: Message[]): Promise<void> {
  if (before.some((m) => m.role === 'assistant' && !m.error)) return
  const problem = `Couldn't open ${directory} on the machine.`
  const there = await api<{ cwd?: string } | null>('POST', code.directoryPath(machine, chatId), { path: directory })
    .catch((e) => { throw new Error(`${problem} ${message(e)}`) })
  if (!there?.cwd) throw new Error(problem)
}

// --------------------------------------------------------------- artifacts

const artifacts = artifactPanel({
  get: () => state.artifact, set: (artifact) => set({ artifact, artifactList: false }), api, toast,
  where: () => ({ config: state.app?.server?.config, user: state.app?.user })
})

/** Artifacts are shown in the main window only, along with the chat. */
export const openArtifact = async (id: string, title?: string): Promise<void> =>
  isQuick ? handOver({ id, title: title ?? 'Artifact' }) : artifacts.open(id, title)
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

/** Only its owner or an administrator may. The server doesn't tell API keys who they are, so there it has to say no itself. */
export const mayDelete = (artifact: Artifact, s: State): boolean => {
  const user = s.app?.user
  return !user?.id || user.role === 'admin' || artifact.user_id === user.id
}

/** Deletes an artifact for everyone. Returns whether it is gone. */
export async function deleteArtifact({ id, title }: Artifact): Promise<boolean> {
  try {
    await api('DELETE', `/api/v1/artifacts/${id}/delete`)
  } catch (e) {
    // Someone else may have been quicker.
    if (!(e instanceof RequestError) || e.status !== 404) {
      toast(`Couldn't delete "${title}". ${e instanceof RequestError && e.status === 403 ? 'Only its owner or an administrator can.' : message(e)}`)
      return false
    }
  }
  chatOf.delete(id)
  if (state.artifact?.id === id) closeArtifact()
  return true
}

/** By artifact, the chat it was found in. */
const chatOf = new Map<string, string>()
/** How far to look for one: pages of chats, and chats to read. */
const MOST_PAGES = 50
const MOST_CHATS = 40

/** The saved chat that an artifact is from, or null. Gives up once nobody is waiting for it. */
async function findChat(artifact: Artifact, waiting: () => boolean): Promise<any> {
  const read = async (chatId: string): Promise<any> => {
    try {
      const saved = await api<any>('GET', `/api/v1/chats/${chatId}`)
      return cameFrom(saved?.chat, artifact.id) ? saved : null
    } catch (e) {
      if (e instanceof RequestError && e.refused) return null
      throw e
    }
  }
  const known = chatOf.get(artifact.id)
  const before = known && await read(known)
  if (before) return before
  const since = artifact.created_at ?? Infinity
  const chats: ChatItem[] = []
  for (let page = 1; page <= MOST_PAGES && waiting(); page++) {
    const items = await api<ChatItem[]>('GET', `/api/v1/chats/?page=${page}&include_folders=true&include_pinned=true`)
    chats.push(...items)
    // The latest come first.
    if (items.length < PAGE || !goesOnAfter(items.at(-1)!, since)) break
  }
  const ids = chatsAround(chats, artifact).slice(0, MOST_CHATS)
  for (let i = 0; i < ids.length && waiting(); i += 4) {
    const found = (await Promise.all(ids.slice(i, i + 4).map(read))).find(Boolean)
    if (found) {
      chatOf.set(artifact.id, found.id)
      return found
    }
  }
  return null
}

/** Opens an artifact from the list of all of them, and then the chat it is from beside it. */
export async function openWithChat(artifact: Artifact): Promise<void> {
  void openArtifact(artifact.id, artifact.title)
  const from = currentChat(state)
  if (cameFrom(from, artifact.id)) return
  // Finding the chat can take a moment. Whoever has gone somewhere else by then stays there.
  const waiting = (): boolean => state.artifact?.id === artifact.id && state.current === from.key
  try {
    const saved = await findChat(artifact, waiting)
    if (!waiting()) return
    if (!saved) return toast("Couldn't find the chat this artifact is from. It may be archived, deleted or someone else's.")
    const inCode = state.codeFolders.includes(saved.folder_id)
    const switches = !!from.code !== inCode
    if (switches) otherView = { key: from.key, id: from.id }
    const opening = openChat(saved.id, inCode, true)
    if (switches) void refreshChats()
    await opening
  } catch (e) {
    if (waiting()) toast(`Couldn't look for the chat this artifact is from. ${message(e)}`)
  }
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
    if (key === state.current && !isQuick) void openArtifact(page.artifact)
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
  if (made && key === state.current && !isQuick && !openedBy.has(reply.id)) void openArtifact(made.id, made.title)
}

// ------------------------------------------------------------ opening chats

/** Starts a chat among the ones in view, or goes on with one that was being written. */
export function startNewChat(temporary = false, folderId?: string): void {
  beginChat({ temporary, folderId, code: !folderId && !!currentChat(state).code })
}

/** Goes to a chat, and keeps those of the others that are still needed, such as ones with a message half written. */
function show(chat: OpenChat, needed: (other: OpenChat) => unknown): void {
  const open = Object.fromEntries(Object.entries(state.open).filter(([, c]) =>
    needed(c) || ((c.id || isBlank(c)) && state.unsent[c.key]) || c.streaming || c.saveError || saving.has(c.key) || c.key === otherView?.key))
  open[chat.key] = chat
  set({ open, unsent: Object.fromEntries(Object.entries(state.unsent).filter(([key]) => open[key])), current: chat.key })
}

function beginChat({ temporary = false, folderId, code: inCode }: { temporary?: boolean; folderId?: string; code: boolean }): void {
  const from = currentChat(state)
  const { model } = from
  temporary &&= !inCode // Agents only work in chats that are saved.
  const written = Object.values(state.open).filter((c) => isBlank(c) && state.unsent[c.key] && !!c.code === inCode)
  // With the message in view, this only changes what kind of chat it is for. Otherwise the chat is as it was left.
  const here = written.find((c) => c.key === from.key)
  const before = here ? { ...here, temporary, folderId } : written.findLast((c) => c.temporary === temporary && c.folderId === folderId)
    ?? (folderId ? undefined : written.findLast((c) => c.temporary === temporary))
  const place = state.machines && code.placeFor(state.machines, state.codeFolder) || code.NOWHERE
  const chat: OpenChat = before ?? (inCode
    ? { ...newChat(codeModel(place)), code: place }
    : {
        ...newChat(state.models.some((m) => m.id === model) && !state.app?.settings.defaultModel ? model : preferredModel(), temporary),
        ...(folderId ? { folderId } : {})
      })
  if (!here) closeArtifact() // It belongs to the other chat.
  // Finished chats are cheap to load again; ones still being answered or saved have to stay.
  show(chat, (c) => c.unsavedModel)
  // Its message box is there already, so nothing else would put the cursor in it.
  if (here) globalThis.dispatchEvent?.(new Event('composer:focus'))
  refresh()
  if (inCode) void loadCode()
}

const fromServer = (saved: any): Pick<OpenChat, 'id' | 'title' | 'history' | 'model' | 'params' | 'tasks'> => {
  const history: History = saved.chat?.history?.messages ? saved.chat.history : tree.emptyHistory()
  const last = tree.thread(history).findLast((m) => m.role === 'assistant')
  // What was picked last, here or elsewhere, also if no message was sent since.
  const picked = [saved.chat?.models].flat().find(Boolean)
  return {
    id: saved.id, title: saved.title, model: picked ?? last?.model ?? '', params: saved.chat?.params, tasks: native.tasksIn(saved),
    history: { currentId: history.currentId ?? null, messages: history.messages }
  }
}

/**
 * Chats are opened from the list in view, so a chat is in Code if the one before it was. Once loaded, it says so itself.
 * An artifact beside the chat goes away with the old one, unless it belongs to the new one.
 */
export async function openChat(id: string, inCode = !!currentChat(state).code, keepArtifact = false): Promise<void> {
  const existing = keyOf(id)
  const chat = existing ? state.open[existing]! : { ...newChat(''), id, title: listed(id)?.title ?? 'Chat', loading: true, ...(inCode ? { code: code.NOWHERE } : {}) }
  if (chat.key === state.current) globalThis.dispatchEvent?.(new Event('composer:focus')) // As in `beginChat`.
  else if (!keepArtifact) closeArtifact()
  show(chat, (c) => c.id)
  await reloadChat(chat.key)
}

/** Whether everything in a chat has reached the server, or will without this window. Then it can go on in the other one. */
export function canHandOver(chat: OpenChat, s: State): boolean {
  const { id, streaming } = chat
  const underWay = !streaming || (!!runs.get(streaming.messageId)?.started && !streaming.stopping && streaming.question?.ack === undefined)
  return !!id && underWay && !chat.loading && !chat.saveError && !saving.has(chat.key) && canMove(unsentIn(chat.key, s))
}
const canMove = ({ files, sending }: Unsent): boolean => !sending && files.every((f) => f.ready)

/** From the small window: the chat goes on in the main one, and here the next question starts a new one. */
export function handOver(artifact?: HandOver['artifact']): void {
  const chat = currentChat(state)
  if (!chat.id || !canHandOver(chat, state)) return toast("This chat can't be moved to the main window yet. Try again in a moment.")
  const { text, files } = unsentIn(chat.key, state)
  window.app.handOver({ id: chat.id, text, files: files.map((f) => f.ready!), ...(artifact ? { artifact } : {}) })
  forget(chat.id)
}

/**
 * In the small window, which has no list to go back to a chat: what someone was still writing there waits for them in
 * the main one.
 */
export function startNewQuestion(): void {
  const chat = currentChat(state)
  const unsent = unsentIn(chat.key, state)
  if (!isBlank(chat) && (unsent.text || unsent.files.length)) {
    if (!chat.id || !canMove(unsent)) return toast("Your message in this chat isn't sent yet, and can't be put aside right now. Try again in a moment.")
    window.app.handOver({ id: chat.id, text: unsent.text, files: unsent.files.map((f) => f.ready!), waiting: true })
    setUnsent(chat.key, { text: '', files: [] })
    toast("Your unsent message is in that chat in the main window.")
  }
  startNewChat()
}

/** In the main window: goes on with a chat from the small one. */
function takeOver({ id, text, files, artifact, waiting }: HandOver): void {
  if (state.phase !== 'ready') return
  if (!waiting) {
    const from = currentChat(state)
    if (from.code) otherView = { key: from.key, id: from.id }
    void openChat(id, false)
  } else if (!keyOf(id)) {
    const chat = { ...newChat(''), id, title: listed(id)?.title ?? 'Chat', loading: true }
    set({ open: { ...state.open, [chat.key]: chat } })
  }
  // There may be something in its message box already, from an earlier visit.
  setUnsent(keyOf(id)!, (now) => ({ text: [now.text, text].filter(Boolean).join('\n\n'), files: [...now.files, ...files.map(attached)] }))
  if (artifact) void openArtifact(artifact.id, artifact.title)
  void refreshChats()
}
const attached = (ready: Attachment): Pending => ({ key: crypto.randomUUID(), name: ready.name ?? 'File', image: tree.isImage(ready), ready })

/** What someone had in front of them, with what they hadn't sent yet. */
interface InView extends Omit<HandOver, 'id' | 'waiting'> { who: string; id: string | null; code: boolean; folderId?: string; model: string }
const IN_VIEW = 'in-view'
const who = (): string => [state.app?.server?.url, state.app?.user?.id].join(' ')

/**
 * iOS ends an app that is out of sight whenever it needs the room, and people don't get to know. So on a phone, what is
 * in view is kept while they are away, and the next start goes on there.
 */
function keepView(): void {
  const { phase, artifact } = state
  const chat = currentChat(state)
  if (document.hasFocus() || phase !== 'ready' || chat.temporary) return localStorage.removeItem(IN_VIEW)
  const { text, files } = unsentIn(chat.key, state)
  const view: InView = {
    who: who(), id: chat.id, code: !!chat.code, folderId: chat.folderId, model: chat.model, text,
    // There may not be room for whole pictures.
    files: files.flatMap(({ ready }) => (ready && !isOnlyHere(ready) ? ready : [])),
    ...(artifact && { artifact: { id: artifact.id, title: artifact.title } })
  }
  localStorage.setItem(IN_VIEW, JSON.stringify(view))
}

function goBack(): void {
  const last: InView | null = JSON.parse(localStorage.getItem(IN_VIEW) ?? 'null')
  localStorage.removeItem(IN_VIEW) // If this is what ended the page, then it does so only once.
  listeners.add(keepView)
  addEventListener('blur', keepView)
  if (last?.who !== who()) return
  const { id, folderId, model, text, files, artifact } = last
  if (id) void openChat(id, last.code)
  else {
    show({ ...newChat(model), ...(folderId ? { folderId } : {}), ...(last.code ? { code: code.NOWHERE } : {}) }, () => false)
    if (last.code) void loadCode()
  }
  setUnsent(state.current, { text, files: files.map(attached) })
  if (artifact) void openArtifact(artifact.id, artifact.title)
}

/** Whether anything couldn't be loaded or saved, as while the server is out of reach. */
const lacksSomething = ({ chatsError, modelsError, codeError, folderChats, open }: State): boolean =>
  !!(chatsError || modelsError || codeError) || Object.values(folderChats).some(({ error }) => error) ||
  Object.values(open).some(({ loadError, saveError }) => loadError || saveError)

/** When the window or the connection comes back: catch up with other devices, and finish saves that failed. */
export function catchUp(): void {
  if (state.phase !== 'ready') return
  for (const chat of Object.values(state.open)) if (chat.saveError && !chat.streaming) void save(chat.key)
  void refreshChats()
  refresh()
  if (currentChat(state).code) void loadCode()
  saveModels()
  void reloadChat(state.current)
  if (!state.app?.liveId) artifacts.catchUp()
}

/** Where a saved chat's agent works, if it is in Code. */
function placeOf(saved: any, chat: OpenChat): Place | undefined {
  if (state.codeFolder ? !state.codeFolders.includes(saved.folder_id) : !chat.code) return undefined
  return { machine: saved.chat?.machine_id ?? '', directory: saved.chat?.working_directory || code.WORKSPACE }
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
    next.history = tree.keepBranch(next.history, now.history)
    if (next.title === UNNAMED && !now.loading) next.title = now.title
    const same = JSON.stringify(next.history) === JSON.stringify(now.history)
    // A pick from here that this answer may be older than.
    const mine = chat.unsavedModel || now.unsavedModel || now.model !== chat.model
    const model = mine ? now.model : next.model || now.model
    setChat(key, { ...next, history: same ? now.history : next.history, loading: false, loadError: null, model, code: placeOf(saved, now) })
    resumeRun(key, saved)
    // It may be newer than our list.
    const known = state.open[key]!
    if (known.code) { if (key === state.current && !modelOf(known, state)) void loadCode() }
    else if (model && !modelOf(known, state)) void loadModels()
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
    set({}) // What depends on it, such as whether a chat can move to the main window, looks again.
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
  return { models: [chat.model], history, messages, files: tree.documents(messages), timestamp: Date.now(),
    ...(chat.code ? { machine_id: chat.code.machine, working_directory: chat.code.directory } : {}) }
}

// ------------------------------------------------------------------ sending

const seconds = (): number => Math.floor(Date.now() / 1000)

/** Sends a message after `parentId`; editing an earlier message sends a sibling of it. */
/** Sends what is in a chat's message box. If that fails, it is still there. */
export async function sendUnsent(key: string): Promise<void> {
  const { text, files, sending } = unsentIn(key, state)
  const sent = new Set(files.map((f) => f.key))
  let attachments = files.map((f) => f.ready!)
  if (sending) return
  if (anyOnlyHere(attachments)) {
    setUnsent(key, { sending: true })
    try {
      const chat = state.open[key]!
      attachments = await makeReady(attachments, uploadsPictures(chat, state), !!chat.code)
    } catch (e) {
      setUnsent(key, { sending: false })
      return toast(`Couldn't upload the picture, so nothing was sent. ${message(e)}`)
    }
    // So that it isn't uploaded again if the message has to wait after all.
    setUnsent(key, (now) => ({ sending: false, files: now.files.map((f) => (sent.has(f.key) ? { ...f, ready: attachments[files.findIndex((g) => g.key === f.key)]! } : f)) }))
    const chat = state.open[key]
    if (!chat || chat.streaming || !usable(chat, state)) return
  }
  setUnsent(key, (now) => ({ text: '', files: now.files.filter((f) => !sent.has(f.key)) }))
  await send(key, text.trim(), attachments)
}

export async function send(key: string, text: string, files: Attachment[], parentId?: string | null): Promise<void> {
  const chat = state.open[key]
  if (!chat || chat.streaming || !ready(chat) || !chat.model) return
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
  if (!chat || chat.streaming || !ready(chat) || !chat.model) return
  const model = modelOf(chat, state)
  const reply: Message = {
    id: crypto.randomUUID(), parentId: userId, childrenIds: [], role: 'assistant', content: '', model: chat.model,
    modelName: model?.name ?? chat.model, modelIdx: 0, timestamp: seconds()
  }
  // The server takes the chat's model from the question, which may have been asked with another one before.
  const question = { ...chat.history.messages[userId]!, models: [chat.model] }
  const history = tree.append({ ...chat.history, messages: { ...chat.history.messages, [userId]: question } }, reply)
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
    config: state.app!.server!.config, user: state.app!.user, model: modelOf(chat, state), offer,
    tools: !withoutTools(chat, state), webSearch: search === 'auto' || (search === 'ask' && searches), images: images === 'auto' || (images === 'ask' && imagesOn(chat, state))
  }) : extras.NO_EXTRAS
  // These are the person's own, so the last ones we know will do.
  const { web } = state
  if (!offer) toast(`Couldn't check what the server allows right now, so this message goes without tools, web search or images${web ? '' : ', and without your settings from the web page'}.`)
  const system = preferences.systemPrompt(chat.params, settings.instructions, web)
  const picks = options.picksToSend(state.picks, controlsFor(chat))
  const approval = live ? native.approvalMode(chat.params, offer ? offer.settings : ASK_FIRST) : undefined
  return {
    model: chat.model,
    // Older servers send the reply here, where it is read bit by bit.
    stream: !live || preferences.streams(modelOf(chat, state)?.info?.params, chat.params, web),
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
      // Someone else may have signed in since, and loaded it for themselves.
      if (images.get(location) === loading) images.delete(location)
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
  void checkOptions(key, failure)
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
    const { code: place } = chat
    if (place && chat.id) await enterDirectory(place, chat.id, tree.thread(chat.history, question.parentId))
    if (!runs.has(messageId)) return
    const started = await creating(key, (where) => api<{ chat_id?: string }>('POST', '/api/chat/completions', {
      ...body,
      ...where,
      id: messageId,
      // Any name will do for the server to run its built-in tools. A real one also lets them ask questions.
      session_id: state.app!.liveId ?? crypto.randomUUID(),
      parent_id: question.parentId,
      user_message: question,
      ...(temporary ?? chat.id ? { chat_id: temporary ?? chat.id } : {}),
      ...(place ? { machine_id: place.machine, ...(chat.id ? {} : { machine_cwd: place.directory }) } : {}),
      background_tasks: { title_generation: isFirst && !temporary, tags_generation: isFirst && !temporary, follow_up_generation: false }
    }))
    if (!temporary && !started?.chat_id) throw new Error("The server didn't start a reply.")
    if (!runs.has(messageId)) return
    begun(messageId, started?.chat_id)
  } catch (e) {
    const arrived = e instanceof RequestError && e.unsure ? await arrivedAnyway(messageId).catch(() => null) : null
    if (!runs.has(messageId)) return
    if (arrived) begun(messageId, arrived)
    else {
      fail(messageId, message(e))
      // It may be the machine or the model that is gone.
      if (key === state.current && state.open[key]?.code) void loadCode()
    }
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

/** Ends a reply that the server doesn't have. It is saved from here, unless there is no chat for it there any more. */
function fail(messageId: string, error: string, keep = true): void {
  const run = runs.get(messageId)
  const streaming = streamingOf(messageId)
  forgetRun(messageId)
  if (!run || !streaming) return
  const { history, temporary } = state.open[run.key]!
  const reply = { ...native.draftMessage(history.messages[messageId]!, streaming.draft), done: true, error: { content: error } }
  setChat(run.key, { streaming: null, history: { ...history, messages: { ...history.messages, [messageId]: reply } } })
  void checkOptions(run.key, error)
  if (!temporary && keep) void save(run.key)
}

/** Takes the server's copy of a finished chat. */
function complete(messageId: string, saved: any): void {
  const run = runs.get(messageId)
  const chat = run && state.open[run.key]
  forgetRun(messageId)
  if (!run || !chat) return
  const next = fromServer(saved)
  const history = tree.mergeHistories(next.history, chat.history)
  setChat(run.key, { streaming: null, history, title: next.title === UNNAMED ? chat.title : next.title, saveError: null, tasks: next.tasks })
  const reply = history.messages[messageId]!
  showArtifact(run.key, reply)
  void checkOptions(run.key, reply.error)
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
  void checkOptions(run.key, failure)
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
    if (run.temporary && e instanceof RequestError && e.status === 404) fail(messageId, message(e))
    // Otherwise we're offline or the server is busy. The reply carries on without us.
  } finally {
    run.checking = false
  }
  if (!runs.has(messageId)) return
  const urgent = streamingOf(messageId)?.draft.ended
  run.timer = setTimeout(() => check(messageId), urgent ? 250 : state.app?.liveId && !run.idle ? 8000 : 800)
}

async function checkSaved(messageId: string, run: Run): Promise<void> {
  const { id, tasks } = state.open[run.key]!
  const saved = await api<any>('GET', `/api/v1/chats/${id}`).catch((e) => {
    // Of a chat that isn't there, the server says 401. Whether the sign-in is at fault has been checked by then.
    if (!(e instanceof RequestError) || ![401, 403, 404].includes(e.status)) throw e
    fail(messageId, `This chat can't be reached on the server any more, so it may have been deleted. ${message(e)}`, false)
  })
  const streaming = streamingOf(messageId)
  if (!streaming) return
  // Unless a newer list arrived in the meantime.
  if (state.open[run.key]!.tasks === tasks) setChat(run.key, { tasks: native.tasksIn(saved) })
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

function receiveLive({ id, events, answered }: Live): void {
  if (answered !== undefined) {
    for (const messageId of runs.keys()) if (streamingOf(messageId)?.question?.ack === answered) setStreaming(messageId, { question: undefined })
  }
  if (id !== undefined) {
    if (state.app) set({ app: { ...state.app, liveId: id } })
    compacting.clear()
    // Catch up on whatever was missed.
    for (const messageId of runs.keys()) void check(messageId)
    if (id) {
      artifacts.catchUp()
      if (lacksSomething(state)) catchUp() // So that nobody has to ask for it again.
      else saveModels()
    }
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
  } else if (type === 'chat:message:todos') {
    if (key) setChat(key, { tasks: native.tasksIn(data) })
    return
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
  // For the other window, or for the web page only, such as running code in it. Unless one of the windows takes it,
  // the main process says no, which keeps the tool from waiting for an answer.
  else window.app.declineLive(event.ack!)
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

/** Exports the branch that is shown, or that would be if the chat isn't open. */
export async function exportChat(id: string): Promise<void> {
  try {
    const saved = await api<any>('GET', `/api/v1/chats/${id}`)
    let { history, title } = fromServer(saved)
    const chat = state.open[keyOf(id) ?? '']
    if (chat?.history.currentId) {
      const reply = chat.streaming?.messageId
      // There is nothing in a reply yet that the server doesn't have.
      const ours = reply && !history.messages[reply] ? tree.removeLeaf(chat.history, reply) : chat.history
      history = tree.mergeHistories(history, ours)
      // Another device may have gone on from there.
      if (history.currentId) history.currentId = tree.newestLeaf(history, history.currentId)
    }
    const body = tree.thread(history).map((m) =>
      `## ${m.role === 'user' ? 'You' : modelNameOf(state, m)}\n\n${tree.plainText(m)}`).join('\n\n')
    if (await window.app.saveText(`${title}.md`, `# ${title}\n\n${body}\n`)) toast('Chat exported.')
  } catch (e) {
    toast(`Couldn't export the chat. ${message(e)}`)
  }
}
