import { app, safeStorage } from 'electron'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, type Settings } from '../shared/types'
import { isMac, signedAs } from './build'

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

/** The sites that someone lets one version of an artifact connect to, and those they don't. */
export interface SiteChoices { version: string; allowed: string[]; blocked: string[] }

interface File {
  serverUrl: string
  auth: string // encrypted
  settings: Partial<Settings>
  trustedCertificates: Record<string, string>
  /** By server, account and artifact. */
  artifactSites?: Record<string, SiteChoices>
  bounds?: Bounds
  /** The Mac build that encrypted `auth`. */
  signedAs?: string
}

export class Store {
  private path = join(app.getPath('userData'), 'config.json')
  private data: File = { serverUrl: '', auth: '', settings: {}, trustedCertificates: {} }
  private auth: Auth | null = null
  /** There was a saved sign-in, but this Mac app can't read it. */
  signInLost = false

  constructor() {
    try {
      if (existsSync(this.path)) this.data = { ...this.data, ...JSON.parse(readFileSync(this.path, 'utf8')) }
    } catch (e) {
      console.error('Could not read settings, starting fresh:', e)
    }
    if (isMac && this.data.signedAs !== signedAs) this.changeSigner()
    try {
      if (this.data.auth) this.auth = JSON.parse(safeStorage.decryptString(Buffer.from(this.data.auth, 'base64')))
    } catch {
      this.data.auth = '' // Encrypted for another account on this computer; sign in again.
      this.signInLost = isMac
    }
  }

  /**
   * The key that encrypts the sign-in is in the Keychain, which only gives it to the app that made it,
   * going by its signature. To any other build, such as a release that replaces a test build, macOS
   * would show a password prompt that is hard to make sense of. So drop the key and sign in again.
   */
  private changeSigner(): void {
    if (this.data.auth) this.signInLost = true
    this.data.auth = ''
    if (this.data.signedAs !== undefined) {
      try {
        execFileSync('/usr/bin/security', ['delete-generic-password', '-s', `${app.getName()} Safe Storage`], { stdio: 'ignore', timeout: 10_000 })
      } catch { /* it was already gone */ }
    }
    this.data.signedAs = signedAs
    this.save()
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

  // On a Mac, `closeToTray` is the menu bar icon, which is on to begin with.
  get settings(): Settings {
    return { ...DEFAULT_SETTINGS, closeToTray: isMac, ...(isMac ? { quickHotkey: 'Option+Shift+Space' } : {}), ...this.data.settings }
  }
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

  /** What was chosen for this version. For any other there is nothing, so the artifact asks again once it changes. */
  siteChoices(artifact: string, version: string): SiteChoices {
    const saved = this.data.artifactSites?.[artifact]
    return saved?.version === version ? saved : { version, allowed: [], blocked: [] }
  }
  saveSiteChoices(artifact: string, choices: SiteChoices): void {
    const { [artifact]: _, ...others } = this.data.artifactSites ?? {}
    this.data.artifactSites = choices.allowed.length || choices.blocked.length ? { ...others, [artifact]: choices } : others
    this.save()
  }

  get bounds(): Bounds | undefined { return this.data.bounds }
  set bounds(bounds: Bounds | undefined) { this.data.bounds = bounds; this.save() }
}
