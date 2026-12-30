import { EventEmitter } from 'node:events'

/** As much of Electron as src/main/client.ts uses, without any windows or network. */

type Fetch = (url: string, init: RequestInit) => Promise<Response>

export const fake = {
  /** Answers every request the app makes. */
  fetch: (async () => { throw new Error('net::ERR_CONNECTION_REFUSED') }) as Fetch,
  /** The value of the sign-in window's token cookie, once it has one. */
  cookie: '',
  windows: [] as BrowserWindow[]
}

export class FakeSession {
  permissionRequest: ((contents: unknown, permission: string, callback: (allowed: boolean) => void) => void) | null = null
  permissionCheck: (() => boolean) | null = null
  webRequest = { onBeforeSendHeaders: () => {} }
  cookies = { get: async () => (fake.cookie ? [{ value: fake.cookie }] : []) }
  fetch: Fetch = (url, init) => fake.fetch(url, init)
  setCertificateVerifyProc(): void {}
  setPermissionRequestHandler(handler: FakeSession['permissionRequest']): void { this.permissionRequest = handler }
  setPermissionCheckHandler(handler: FakeSession['permissionCheck']): void { this.permissionCheck = handler }
  getUserAgent(): string { return 'Chrome/1 Electron/1' }
  setUserAgent(): void {}
  async closeAllConnections(): Promise<void> {}
  async clearStorageData(): Promise<void> {}
}

export class FakeContents extends EventEmitter {
  openHandler: ((details: { url: string }) => { action: string; overrideBrowserWindowOptions?: any }) | null = null
  setWindowOpenHandler(handler: FakeContents['openHandler']): void { this.openHandler = handler }
  getURL(): string { return 'about:blank' }
}

export class BrowserWindow extends EventEmitter {
  options: any
  webContents = new FakeContents()
  private gone = false
  constructor(options: any = {}) { super(); this.options = options; fake.windows.push(this) }
  isDestroyed(): boolean { return this.gone }
  destroy(): void { this.gone = true; this.emit('closed') }
  async loadURL(): Promise<void> {}
}

export const session = { fromPartition: () => new FakeSession() }
export const app = { getName: () => 'Test', isPackaged: false }
export const shell = { openExternal: async () => {} }
