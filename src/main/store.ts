import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, type Settings } from '../shared/types'

/**
 * How we are signed in.
 * - session: recent servers; a short-lived token plus a refresh token that changes on every use
 * - token: older servers; one long-lived token
 * - apikey: a key the user pasted
 */
export type Auth =
  | { kind: 'session'; token: string; expiresAt: number; margin?: number; refreshToken: string; refreshId?: string }
  | { kind: 'token'; token: string }
  | { kind: 'apikey'; token: string }

interface Bounds { x?: number; y?: number; width: number; height: number; maximized?: boolean }

interface File {
  serverUrl: string
  auth: string // encrypted
  settings: Partial<Settings>
  trustedCertificates: Record<string, string>
  bounds?: Bounds
}

export class Store {
  private path = join(app.getPath('userData'), 'config.json')
  private data: File = { serverUrl: '', auth: '', settings: {}, trustedCertificates: {} }
  private auth: Auth | null = null

  constructor() {
    try {
      if (existsSync(this.path)) this.data = { ...this.data, ...JSON.parse(readFileSync(this.path, 'utf8')) }
    } catch (e) {
      console.error('Could not read settings, starting fresh:', e)
    }
    try {
      if (this.data.auth) this.auth = JSON.parse(safeStorage.decryptString(Buffer.from(this.data.auth, 'base64')))
    } catch {
      this.data.auth = '' // Encrypted for another Windows account; sign in again.
    }
  }

  private save(): void {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const temp = this.path + '.tmp'
    writeFileSync(temp, JSON.stringify(this.data, null, 2))
    renameSync(temp, this.path)
  }

  get serverUrl(): string { return this.data.serverUrl }
  set serverUrl(url: string) { this.data.serverUrl = url; this.save() }

  getAuth(): Auth | null { return this.auth }
  setAuth(auth: Auth | null): void {
    this.auth = auth
    // Without OS encryption the sign-in lasts until the app closes; it is never written in the clear.
    this.data.auth = auth && safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(JSON.stringify(auth)).toString('base64')
      : ''
    this.save()
  }

  get settings(): Settings { return { ...DEFAULT_SETTINGS, ...this.data.settings } }
  patchSettings(patch: Partial<Settings>): Settings {
    const known = Object.fromEntries(Object.entries(patch).filter(([key]) => key in DEFAULT_SETTINGS))
    this.data.settings = { ...this.data.settings, ...known }
    this.save()
    return this.settings
  }

  trustedCertificate(host: string): string | undefined { return this.data.trustedCertificates[host] }
  trustCertificate(host: string, fingerprint: string): void {
    this.data.trustedCertificates[host] = fingerprint
    this.save()
  }

  get bounds(): Bounds | undefined { return this.data.bounds }
  set bounds(bounds: Bounds | undefined) { this.data.bounds = bounds; this.save() }
}
