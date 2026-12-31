import { EventEmitter } from 'node:events'

/** As much of Electron as src/main/client.ts uses, without any windows or network. */

type Fetch = (url: string, init: RequestInit) => Promise<Response>

export const fake = {
  /** Answers every request the app makes. */
  fetch: (async () => { throw new Error('net::ERR_CONNECTION_REFUSED') }) as Fetch,
  /** The value of the sign-in window's token cookie, once it has one. */
  cookie: '',
  /** How this computer reaches the web. */
  proxy: 'DIRECT',
  windows: [] as BrowserWindow[],
  views: [] as WebContentsView[]
}

export class FakeSession extends EventEmitter {
  permissionRequest: ((contents: unknown, permission: string, callback: (allowed: boolean) => void) => void) | null = null
  permissionCheck: (() => boolean) | null = null
  beforeRequest: ((details: { url: string; resourceType?: string; webContentsId?: number }, callback: (answer: { cancel: boolean }) => void) => void) | null = null
  headersReceived: ((details: object, callback: (answer: { responseHeaders?: Record<string, string[]> }) => void) => void) | null = null
  pages = new Map<string, (request: Request) => Promise<Response>>()
  proxy: object | null = null
  spellChecker = true
  webRequest = {
    onBeforeSendHeaders: () => {},
    onBeforeRequest: (handler: FakeSession['beforeRequest']) => { this.beforeRequest = handler },
    onHeadersReceived: (handler: FakeSession['headersReceived']) => { this.headersReceived = handler }
  }
  protocol = { handle: (scheme: string, handler: (request: Request) => Promise<Response>) => { this.pages.set(scheme, handler) } }
  cookies = { get: async () => (fake.cookie ? [{ value: fake.cookie }] : []) }
  /** Follows redirects as Electron does: with every header, to anywhere, and without saying where it ended up. */
  fetch: Fetch = async (url, init) => {
    const response = await fake.fetch(url, init)
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    let headers = Object.fromEntries([...response.headers].map(([key, value]) => [key, [value]]))
    this.headersReceived?.({ url, statusCode: response.status, responseHeaders: headers }, (answer) => { headers = answer.responseHeaders ?? headers })
    if (!headers.location) return new Response(null, { status: response.status, headers: Object.entries(headers).map(([key, [value]]) => [key, value!]) })
    if (init.redirect === 'error') throw new Error("Attempted to redirect, but redirect policy was 'error'")
    const same = response.status > 303 || !init.method
    return this.fetch(new URL(headers.location[0]!, url).href, same ? init : { ...init, method: 'GET', body: undefined })
  }
  setCertificateVerifyProc(): void {}
  setPermissionRequestHandler(handler: FakeSession['permissionRequest']): void { this.permissionRequest = handler }
  setPermissionCheckHandler(handler: FakeSession['permissionCheck']): void { this.permissionCheck = handler }
  getUserAgent(): string { return 'Chrome/1 Electron/1' }
  setUserAgent(): void {}
  async closeAllConnections(): Promise<void> {}
  async clearStorageData(): Promise<void> {}
  async clearCache(): Promise<void> {}
  async setProxy(proxy: object): Promise<void> { this.proxy = proxy }
  async resolveProxy(): Promise<string> { return fake.proxy }
  setSpellCheckerEnabled(on: boolean): void { this.spellChecker = on }
}

let contents = 0

export class FakeContents extends EventEmitter {
  id = ++contents
  openHandler: ((details: { url: string }) => { action: string; overrideBrowserWindowOptions?: any }) | null = null
  setWindowOpenHandler(handler: FakeContents['openHandler']): void { this.openHandler = handler }
  getURL(): string { return 'about:blank' }
  /** The page itself, and an artifact's frame in it. */
  mainFrame = { frames: [] as object[], parent: null }
  sent: unknown[][] = []
  closed = false
  send(...message: unknown[]): void { this.sent.push(message) }
  setWebRTCIPHandlingPolicy(): void {}
  isFocused(): boolean { return false }
  focus(): void {}
  getZoomFactor(): number { return 1 }
  setZoomFactor(): void {}
  async loadURL(): Promise<void> {}
  reload(): void {}
  close(): void { this.closed = true }
}

export class WebContentsView {
  options: any
  webContents = new FakeContents()
  bounds: object | null = null
  visible = true
  constructor(options: any = {}) { this.options = options; fake.views.push(this) }
  setBounds(bounds: object): void { this.bounds = bounds }
  setVisible(on: boolean): void { this.visible = on }
  setBackgroundColor(): void {}
}

export class BrowserWindow extends EventEmitter {
  options: any
  webContents = new FakeContents()
  contentView = { children: [] as object[], addChildView(view: object) { this.children.push(view) }, removeChildView(view: object) { this.children = this.children.filter((v) => v !== view) } }
  private gone = false
  constructor(options: any = {}) { super(); this.options = options; fake.windows.push(this) }
  isDestroyed(): boolean { return this.gone }
  destroy(): void { this.gone = true; this.emit('closed') }
  async loadURL(): Promise<void> {}
}

export const session = { fromPartition: () => new FakeSession() }
export const app = { getName: () => 'Test', isPackaged: false }
export const shell = { openExternal: async () => {} }
