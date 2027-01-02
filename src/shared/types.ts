import type { ArtifactTool, Site } from './artifacts'
import type { Attachment } from './chat'
import type { LiveEvent } from './native'

export type Theme = 'system' | 'light' | 'dark'

export interface Settings {
  theme: Theme
  textSize: 'small' | 'medium' | 'large'
  sendWithEnter: boolean
  instructions: string
  temperature: number | null
  defaultModel: string
  closeToTray: boolean
  openAtLogin: boolean
  /** Shows the main window. */
  hotkey: string
  /** Opens the small one for a quick question. */
  quickHotkey: string
  notifyWhenDone: boolean
  autoUpdate: boolean
}

export type UpdateStatus =
  /** Not an installed app, so there is nothing to update. */
  | { state: 'unsupported' }
  | { state: 'idle'; checked?: boolean }
  | { state: 'checking' }
  | { state: 'downloading'; version: string; percent: number }
  /** Downloaded; installs on restart. */
  | { state: 'ready'; version: string }
  /** A newer version exists, but the portable app and Mac test builds can't replace themselves. */
  | { state: 'available'; version: string }
  | { state: 'error' }

/** What the menus and the menu bar icon can ask the window to do. The small one starts over after a while out of sight. */
export type Command = 'new-chat' | 'start-over' | 'focus-composer' | 'settings' | 'search' | 'find' | 'toggle-sidebar'

/** What people see. The app's own `app.getName()` is still the old name; see electron-builder.yml. */
export const APP_NAME = 'Yavlo'

export const DOWNLOAD_PAGE = 'https://github.com/Crash132/yavlo/releases/latest'

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  textSize: 'medium',
  sendWithEnter: true,
  instructions: '',
  temperature: null,
  defaultModel: '',
  closeToTray: false,
  openAtLogin: false,
  hotkey: '',
  quickHotkey: 'Alt+Shift+Space',
  notifyWhenDone: true,
  autoUpdate: true
}

export interface User {
  id: string
  name: string
  email: string
  role: string
  permissions?: { features?: Record<string, boolean>; chat?: Record<string, boolean> }
}

/** The parts of GET /api/config this app uses. */
export interface ServerConfig {
  name: string
  version: string
  onboarding?: boolean
  default_models?: string | null
  default_prompt_suggestions?: { title: string | string[]; content: string }[]
  oauth?: { providers?: Record<string, string> }
  features: Record<string, unknown>
  code?: { interpreter_engine?: string }
}

export interface Server {
  url: string
  config: ServerConfig
}

export interface CertificateProblem {
  host: string
  fingerprint: string
  issuer: string
  subject: string
  reason: string
}

export type ConnectResult =
  /** `user` is set when a saved sign-in for this server still works. */
  | { status: 'ok'; server: Server; user: User | null }
  | { status: 'certificate'; certificate: CertificateProblem }
  | { status: 'error'; message: string }

export type Credentials =
  | { method: 'password'; email: string; password: string }
  | { method: 'ldap'; user: string; password: string }
  | { method: 'apikey'; key: string }
  | { method: 'none' }

export type SignInResult =
  | { status: 'ok'; user: User }
  | { status: 'mfa' }
  | { status: 'error'; message: string }

export type Reply<T = unknown> = { ok: true; data: T } | { ok: false; status: number; message: string }

export interface AppState {
  version: string
  platform: string
  settings: Settings
  serverUrl: string
  server: Server | null
  user: User | null
  /** Why a saved sign-in could not be used right now, e.g. the server is offline. */
  problem: string | null
  updates: UpdateStatus
  liveId: string | null
}

/**
 * News from the server. `id` is there when the connection comes (its ID) or goes (null). `answered` is a question that
 * the other window has answered.
 */
export interface Live { id?: string | null; events?: LiveEvent[]; answered?: number }

/**
 * A chat that goes on in the main window, with what was in its message box, and an artifact to open beside it. If it is
 * `waiting`, the main window only keeps what was in the message box, for when someone opens the chat there.
 */
export interface HandOver { id: string; text: string; files: Attachment[]; artifact?: { id: string; title: string }; waiting?: boolean }

export type ChatEvent =
  | { id: string; type: 'data'; events: unknown[] }
  | { id: string; type: 'done' }
  | { id: string; type: 'error'; message: string }

/** How the app looks right now, which an artifact is told so that it can match. */
export interface Look { theme: 'light' | 'dark'; language: string; font: string; fontSize: string }

/** What an artifact's page starts with. */
export interface ArtifactPage { tools: ArtifactTool[]; state: Record<string, unknown>; sites: Site[] }

/** News from the view that shows an artifact. `key` is the one it was opened with. Whatever is in `data` came from its page. */
export type ArtifactNews = { key: string } & (
  /** The page is there and wants its saved data. It gets a new number each time it loads. */
  | { type: 'connect'; page: number }
  | { type: 'message'; page: number; data: Record<string, unknown> }
  /** All the sites it has wanted to connect to, or that the person has decided about. */
  | { type: 'sites'; sites: Site[] }
  /** A link was clicked. Its address could carry something off, so the person gets to see it first. */
  | { type: 'link'; url: string }
  /** It wants to be printed. On the desktop, that happens without us. */
  | { type: 'print' }
  /** A finger pulled it away from the edge of the screen, back to the chat. Only on a phone. */
  | { type: 'back' }
  | { type: 'failed'; message: string }
)

/** A place in the window, in CSS pixels. */
export interface Place { x: number; y: number; width: number; height: number }

export interface AppBridge {
  state(): Promise<AppState>
  connect(url: string): Promise<ConnectResult>
  trustCertificate(host: string, fingerprint: string): Promise<void>
  signIn(credentials: Credentials): Promise<SignInResult>
  verifyCode(code: string, recovery: boolean): Promise<SignInResult>
  browserSignIn(): Promise<SignInResult>
  cancelBrowserSignIn(): Promise<void>
  signOut(): Promise<void>
  request<T>(method: string, path: string, body?: unknown): Promise<Reply<T>>
  /** `read` is whether the server should take the text out of the file, as it does for documents. */
  upload<T>(name: string, type: string, bytes: ArrayBuffer, read: boolean): Promise<Reply<T>>
  /** Fetches a file from the server as a data: URL. */
  dataUrl(path: string): Promise<Reply<string>>
  startChat(id: string, body: unknown): void
  stopChat(id: string): void
  /** Answers a live event the server is waiting on. */
  answerLive(ack: number, value: unknown): void
  /** Says that one isn't for this window. The server hears about it only if that goes for the other one too. */
  declineLive(ack: number): void
  setSettings(patch: Partial<Settings>): Promise<{ settings: Settings; error?: string }>
  /** Lets the person choose a part of the screen. Resolves to a picture of it (PNG), or null if they chose nothing. */
  captureScreen(): Promise<Reply<Uint8Array<ArrayBuffer> | null>>
  /** For the small window: how tall it has to be, or null if there is a chat in it, which has a height of its own. */
  sizeQuick(height: number | null): void
  hideQuick(): void
  handOver(chat: HandOver): void
  onHandOver(handler: (chat: HandOver) => void): () => void
  /** They were changed in the other window. */
  onSettings(handler: (settings: Settings) => void): () => void
  saveText(name: string, text: string): Promise<boolean>
  /** Says which picture is being right-clicked, for the menu that the main process shows. On a phone, this offers to share it. */
  pointAtImage(address: string, name: string): void
  openExternal(url: string): void
  /** Loads an artifact in a view of its own, apart from this window's page. It stays hidden until it is given a place. */
  openArtifact(key: string, id: string, look: Look): Promise<Reply<ArtifactPage>>
  /** Puts it over a part of the window, or out of sight (null). */
  placeArtifact(place: Place | null): void
  /** A picture of it, for when something of ours has to be on top. */
  pictureArtifact(): Promise<string | null>
  tellArtifact(key: string, page: number, message: object): void
  /** Remembers whether these sites may be reached, or forgets it. It counts from the next time the artifact is opened. */
  chooseSites(key: string, sites: string[], choice: Site['choice']): Promise<void>
  printArtifact(key: string): Promise<Reply<void>>
  /** Resolves to whether a file was saved. */
  saveArtifact(key: string, title: string): Promise<Reply<boolean>>
  closeArtifact(): void
  onArtifact(handler: (news: ArtifactNews) => void): () => void
  notify(title: string, body: string): void
  checkForUpdates(): Promise<void>
  installUpdate(): void
  onUpdates(handler: (status: UpdateStatus) => void): () => void
  onChat(handler: (event: ChatEvent) => void): () => void
  onLive(handler: (live: Live) => void): () => void
  onSignedOut(handler: (message: string) => void): () => void
  onCommand(handler: (command: Command) => void): () => void
}
