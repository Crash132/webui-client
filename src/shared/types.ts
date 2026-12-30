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
  hotkey: string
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

/** What the menus and the menu bar icon can ask the window to do. */
export type Command = 'new-chat' | 'focus-composer' | 'settings' | 'search' | 'toggle-sidebar'

/** What people see. The app's own `app.getName()` is still the old name; see electron-builder.yml. */
export const APP_NAME = 'Yavlo'

export const DOWNLOAD_PAGE = 'https://github.com/Crash132/webui-client/releases/latest'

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

/** News from the server. `id` is there when the connection comes (its ID) or goes (null). */
export interface Live { id?: string | null; events?: LiveEvent[] }

export type ChatEvent =
  | { id: string; type: 'data'; events: unknown[] }
  | { id: string; type: 'done' }
  | { id: string; type: 'error'; message: string }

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
  upload<T>(name: string, type: string, bytes: ArrayBuffer): Promise<Reply<T>>
  /** Fetches a file from the server as a data: URL. */
  dataUrl(path: string): Promise<Reply<string>>
  startChat(id: string, body: unknown): void
  stopChat(id: string): void
  /** Answers a live event the server is waiting on. */
  answerLive(ack: number, value: unknown): void
  setSettings(patch: Partial<Settings>): Promise<{ settings: Settings; error?: string }>
  saveText(name: string, text: string): Promise<boolean>
  openExternal(url: string): void
  notify(title: string, body: string): void
  checkForUpdates(): Promise<void>
  installUpdate(): void
  onUpdates(handler: (status: UpdateStatus) => void): () => void
  onChat(handler: (event: ChatEvent) => void): () => void
  onLive(handler: (live: Live) => void): () => void
  onSignedOut(handler: (message: string) => void): () => void
  onCommand(handler: (command: Command) => void): () => void
}
