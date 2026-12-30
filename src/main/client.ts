import { app, BrowserWindow, session, shell, type Session } from 'electron'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { hostname } from 'node:os'
import { errorMessage } from '../shared/errors'
import { runsReplies } from '../shared/native'
import { SseParser } from '../shared/sse'
import { serverCandidates } from '../shared/url'
import { APP_NAME, type CertificateProblem, type ConnectResult, type Credentials, type Server, type ServerConfig, type SignInResult, type User } from '../shared/types'
import { LiveConnection } from './live'
import { isMac } from './build'
import { confineToWeb, denyPermissions } from './confine'
import type { Auth, Store } from './store'

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

interface TokenReply {
  token?: string
  expires_at?: number | null
  refresh_token?: string
  next_step?: 'enroll' | 'verify' | 'recover' | 'pending'
  challenge_token?: string
}

const NETWORK_ERRORS: Record<string, string> = {
  ERR_NAME_NOT_RESOLVED: "That address couldn't be found. Check the spelling, or your VPN if the server needs one.",
  ERR_CONNECTION_REFUSED: 'Nothing is answering at that address. Is the server running, and is the port right?',
  ERR_CONNECTION_TIMED_OUT: "The server didn't respond in time.",
  ERR_ADDRESS_UNREACHABLE: "That address can't be reached from this network." + (isMac
    ? ` If the server is on your own network, check that ${APP_NAME} is turned on in System Settings → Privacy & Security → Local Network.` : ''),
  ERR_INTERNET_DISCONNECTED: "You're offline.",
  ERR_SSL_PROTOCOL_ERROR: "The server doesn't speak HTTPS on that port. Try http:// instead."
}

/** How long an address that was typed without a scheme gets to answer over HTTPS before HTTP is tried as well. */
const HTTPS_HEAD_START = 2000

function describe(e: unknown): string {
  if (e instanceof HttpError) return e.message
  const text = e instanceof Error ? e.message : String(e)
  const code = /ERR_[A-Z_]+/.exec(text)?.[0]
  if (code) return NETWORK_ERRORS[code] ?? `Couldn't reach the server (${code}).`
  if (e instanceof Error && e.name === 'TimeoutError') return NETWORK_ERRORS.ERR_CONNECTION_TIMED_OUT!
  return text
}

/** Everything that talks to the Open WebUI server. Tokens never leave this process. */
export class Client {
  server: Server | null = null
  user: User | null = null
  problem: string | null = null
  onSignedOut: (message: string) => void = () => {}
  readonly live = new LiveConnection((url, init) => this.ses.fetch(url, { ...init, credentials: 'omit', cache: 'no-store' }), () => this.freshToken())

  private ses: Session
  /** For requests that must not be repeated; see `once`. */
  private single: Session
  private singles = 0
  private failedCertificates = new Map<string, CertificateProblem>()
  private refreshing: Promise<void> | null = null
  private challenge = ''
  private cancelBrowser: (() => void) | null = null
  private streams = new Map<string, AbortController>()

  constructor(private store: Store) {
    this.ses = this.createSession()
    this.single = this.createSession()
  }

  private createSession(): Session {
    const ses = this.prepare(session.fromPartition(`server-${randomUUID()}`))
    // Open WebUI only issues tokens to clients that don't look like a web page,
    // and Chromium labels every request with these headers.
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = details.requestHeaders
      for (const key of Object.keys(headers)) if (/^(sec-fetch-.*|origin|referer)$/i.test(key)) delete headers[key]
      callback({ requestHeaders: headers })
    })
    return ses
  }

  private prepare(ses: Session): Session {
    ses.setCertificateVerifyProc((request, callback) => {
      const { hostname: host, certificate, verificationResult, errorCode } = request
      if (errorCode === 0) return callback(0)
      if (this.store.trustedCertificate(host) === certificate.fingerprint) return callback(0)
      this.failedCertificates.set(host, {
        host,
        fingerprint: certificate.fingerprint,
        issuer: certificate.issuerName,
        subject: certificate.subjectName,
        reason: verificationResult
      })
      callback(-3)
    })
    return ses
  }

  trustCertificate(host: string, fingerprint: string): void {
    this.store.trustCertificate(host, fingerprint)
    this.failedCertificates.delete(host)
    // Chromium remembers its verdict on a certificate for as long as the session lives.
    this.ses = this.createSession()
    this.single = this.createSession()
  }

  // ---------------------------------------------------------------- requests

  private send(path: string, init: RequestInit = {}, base = this.server?.url): Promise<Response> {
    if (!base) throw new HttpError(0, 'Not connected to a server.')
    const target = new URL(base + path)
    if (target.origin !== new URL(base).origin) throw new HttpError(0, 'Refused a request outside the server.')
    init = { ...init, credentials: 'omit', cache: 'no-store' }
    const once = init.method === 'POST' && (path === '/api/chat/completions' || path === '/api/v1/chats/new')
    return once ? this.once(target.href, init) : this.ses.fetch(target.href, init)
  }

  /**
   * When a connection it has used before breaks, Chromium quietly sends the request again, up to several times.
   * That would start several replies or chats. It never does so on a new connection, so these get one each.
   */
  private async once(url: string, init: RequestInit): Promise<Response> {
    const { single } = this
    if (!this.singles++) await single.closeAllConnections()
    try {
      return await single.fetch(url, init)
    } finally {
      this.singles--
    }
  }

  private async json<T>(response: Response): Promise<T> {
    const text = await response.text()
    let body: unknown = text
    try { body = text ? JSON.parse(text) : null } catch { /* keep the text */ }
    if (!response.ok) {
      throw new HttpError(response.status, errorMessage(body, `The server returned an error (${response.status}).`))
    }
    return body as T
  }

  private post<T>(path: string, body: unknown, token?: string): Promise<T> {
    return this.send(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000)
    }).then((r) => this.json<T>(r))
  }

  /** The token to use now, renewed first if it is about to run out. */
  private async freshToken(): Promise<string> {
    const auth = this.store.getAuth()
    if (!auth) throw new HttpError(401, 'You are signed out.')
    if (auth.kind === 'session' && auth.expiresAt - Date.now() / 1000 < (auth.margin ?? 60)) {
      await this.refresh(auth.token)
      const renewed = this.store.getAuth()
      if (!renewed) throw new HttpError(401, 'You are signed out.')
      return renewed.token
    }
    return auth.token
  }

  /** A signed-in request, renewing the session when it has run out. */
  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.freshToken()
    const auth = this.store.getAuth()!
    const attempt = (token: string): Promise<Response> =>
      this.send(path, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } })

    const response = await attempt(token)
    if (response.status !== 401) return response
    // Open WebUI also answers 401 for things that don't exist, so ask it whether the sign-in itself is bad.
    if ((await this.send('/api/v1/auths/', { headers: { Authorization: `Bearer ${token}` } })).status !== 401) return response
    if (auth.kind === 'session') {
      await this.refresh(token)
      return attempt(this.store.getAuth()!.token)
    }
    // Some servers don't let API keys read the profile; that alone doesn't mean the key is bad.
    if (auth.kind === 'apikey') return response
    this.expire()
    throw new HttpError(401, 'Your sign-in has expired.')
  }

  /** `stale` is the token the caller found lacking; if it has already been replaced there is nothing to do. */
  private refresh(stale: string): Promise<void> {
    this.refreshing ??= (async () => {
      const auth = this.store.getAuth()
      if (auth?.kind !== 'session' || auth.token !== stale) return
      // Saved before sending: if the app dies mid-refresh, repeating the same ID gets the same answer.
      const refreshId = auth.refreshId ?? randomUUID()
      this.store.setAuth({ ...auth, refreshId })
      try {
        const reply = await this.post<TokenReply>('/api/v1/auths/sessions/refresh', {
          refresh_token: auth.refreshToken,
          request_id: refreshId
        })
        this.store.setAuth(this.sessionFrom(reply))
        this.live.renew()
      } catch (e) {
        if (e instanceof HttpError && (e.status === 401 || e.status === 403)) {
          this.expire()
          throw new HttpError(401, 'Your sign-in has expired.')
        }
        throw e
      }
    })().finally(() => { this.refreshing = null })
    return this.refreshing
  }

  private expire(): void {
    this.live.stop()
    this.store.setAuth(null)
    this.user = null
    this.onSignedOut('Your sign-in has expired. Sign in again to continue.')
  }

  async request(method: string, path: string, body?: unknown): Promise<unknown> {
    if (!path.startsWith('/api/')) throw new HttpError(0, 'Refused a request outside the API.')
    return this.json(await this.fetch(path, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(120_000)
    }))
  }

  async upload(name: string, type: string, bytes: ArrayBuffer): Promise<unknown> {
    const boundary = `----webui-client-${randomUUID()}`
    const safeName = name.replace(/[\r\n]/g, ' ').replace(/"/g, '%22')
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
      `Content-Type: ${/^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : 'application/octet-stream'}\r\n\r\n`
    const body = Buffer.concat([Buffer.from(head), Buffer.from(bytes), Buffer.from(`\r\n--${boundary}--\r\n`)])
    return this.json(await this.fetch('/api/v1/files/', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body
    }))
  }

  async dataUrl(path: string): Promise<string> {
    if (!path.startsWith('/api/')) throw new HttpError(0, 'Refused a request outside the API.')
    const response = await this.fetch(path)
    if (!response.ok) await this.json(response)
    const type = response.headers.get('content-type')?.split(';')[0] || 'application/octet-stream'
    return `data:${type};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`
  }

  // ------------------------------------------------------------------- chat

  async chat(id: string, body: unknown, emit: (events: unknown[]) => void): Promise<void> {
    const controller = new AbortController()
    this.streams.set(id, controller)
    let pending: unknown[] = []
    const flush = (): void => { if (pending.length) { emit(pending); pending = [] } }
    // Tokens can arrive hundreds of times a second; the window needs far fewer updates.
    const timer = setInterval(flush, 40)
    const take = (payloads: string[]): void => {
      for (const payload of payloads) {
        if (payload.trim() === '[DONE]') continue
        try { pending.push(JSON.parse(payload)) } catch { /* a comment or keep-alive */ }
      }
    }
    try {
      const response = await this.fetch('/api/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      })
      if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream')) {
        pending.push(await this.json(response))
        return
      }
      const parser = new SseParser()
      const decoder = new TextDecoder()
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        take(parser.push(decoder.decode(chunk, { stream: true })))
      }
      take(parser.end())
    } catch (e) {
      if (!controller.signal.aborted) throw e
    } finally {
      clearInterval(timer)
      flush()
      this.streams.delete(id)
    }
  }

  stopChat(id: string): void { this.streams.get(id)?.abort() }

  // ------------------------------------------------------------- connecting

  async connect(input: string): Promise<ConnectResult> {
    const candidates = serverCandidates(input)
    if (!candidates.length) return { status: 'error', message: "That doesn't look like a server address. Try something like http://192.168.1.20:3000." }
    const found = await this.find(candidates)
    if (!('url' in found)) return found
    if (found.url !== this.store.serverUrl) {
      this.live.stop()
      this.store.setAuth(null)
      this.store.serverUrl = found.url
      this.user = null
    }
    this.server = found
    this.problem = null
    return { status: 'ok', server: this.server, user: await this.resumeSignIn() }
  }

  /** The first of these addresses, best first, that has a server. */
  private async find(candidates: string[]): Promise<Server | Exclude<ConnectResult, { status: 'ok' }>> {
    const stop = new AbortController()
    const errors: unknown[] = []
    const tries: Promise<Server | null>[] = []
    try {
      for (const url of candidates) {
        const attempt = this.probe(url, stop.signal).catch((e: unknown) => { errors[candidates.indexOf(url)] = e; return null })
        tries.push(attempt)
        // A refusal comes at once, but a firewall may never answer. Then the next address is tried alongside.
        const early = await Promise.race([attempt, new Promise<undefined>((resolve) => { setTimeout(resolve, HTTPS_HEAD_START) })])
        if (early) return early
        const certificate = this.untrusted(url, errors[tries.length - 1])
        if (certificate) return certificate
      }
      const server = await Promise.any(tries.map((attempt) => attempt.then((found) => found ?? Promise.reject()))).catch(() => null)
      if (server) return server
    } finally {
      stop.abort()
    }
    for (const [i, url] of candidates.entries()) {
      const certificate = this.untrusted(url, errors[i])
      if (certificate) return certificate
    }
    // An answer says more than silence, and otherwise the last resort says more than the first guess.
    return { status: 'error', message: describe(errors.find((e) => e instanceof HttpError) ?? errors.at(-1)) }
  }

  private untrusted(url: string, error: unknown): Extract<ConnectResult, { status: 'certificate' }> | null {
    const certificate = this.failedCertificates.get(new URL(url).hostname)
    return certificate && /ERR_CERT/.test(String(error)) ? { status: 'certificate', certificate } : null
  }

  private async probe(url: string, stop: AbortSignal): Promise<Server> {
    const response = await this.send('/api/config', { signal: AbortSignal.any([stop, AbortSignal.timeout(12_000)]) }, url)
    const config = await this.json<ServerConfig>(response).catch(() => null)
    if (!config || typeof config !== 'object' || !config.features) {
      throw new HttpError(response.status, "Something answered there, but it isn't an Open WebUI server.")
    }
    // Follow http → https and similar redirects, so sign-in goes to the final address.
    const landed = response.url ? response.url.replace(/\/api\/config$/, '') : url
    if (url.startsWith('https:') && !landed.startsWith('https:')) {
      throw new HttpError(0, 'That address redirects to an unencrypted one. If you trust it, type it out with http://.')
    }
    return { url: landed, config }
  }

  /** Picks up where the last run left off. */
  async resume(): Promise<void> {
    if (!this.store.serverUrl) return
    const result = await this.connect(this.store.serverUrl)
    if (this.store.signInLost) this.problem = "This copy of the app can't read the sign-in saved by the one it replaced, so you need to sign in again. Your settings are still here."
    if (result.status === 'error') this.problem = result.message
    if (result.status === 'certificate') this.problem = "The server's certificate isn't trusted, or has changed. Connect again to check it."
  }

  private async resumeSignIn(): Promise<User | null> {
    if (!this.store.getAuth()) return null
    try {
      return await this.finish()
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) this.store.setAuth(null)
      this.problem = describe(e)
      return null
    }
  }

  // ---------------------------------------------------------------- sign-in

  private sessionFrom(reply: TokenReply): Auth {
    const now = Date.now() / 1000
    const expiresAt = reply.expires_at ?? now + 600
    return {
      kind: 'session',
      token: reply.token!,
      expiresAt,
      // Servers can be set to very short sign-ins. Renewing those on every request would hit a rate limit.
      margin: Math.min(60, Math.max(1, (expiresAt - now) / 3)),
      refreshToken: reply.refresh_token!
    }
  }

  /** Loads the account and the fuller config that signed-in users get. */
  private async finish(): Promise<User> {
    const auth = this.store.getAuth()!
    try {
      this.user = await this.json<User>(await this.fetch('/api/v1/auths/'))
    } catch (e) {
      if (auth.kind !== 'apikey') throw e
      // The key may be barred from the profile but still good for models.
      await this.json(await this.fetch('/api/models'))
      this.user = { id: '', name: 'API key', email: '', role: 'user' }
    }
    if (this.user.role === 'pending') {
      this.store.setAuth(null)
      this.user = null
      throw new HttpError(403, 'Your account is waiting for an administrator to approve it.')
    }
    const config = await this.json<ServerConfig>(await this.fetch('/api/config')).catch(() => null)
    if (config?.features && this.server) this.server = { ...this.server, config }
    // The server doesn't take API keys here; without this, replies are followed by asking for them.
    if (this.server && auth.kind !== 'apikey' && runsReplies(this.server.config.version)) this.live.start(this.server.url)
    return this.user
  }

  private async accept(reply: TokenReply): Promise<SignInResult> {
    if (reply.next_step === 'verify' && reply.challenge_token) {
      this.challenge = reply.challenge_token
      return { status: 'mfa' }
    }
    if (reply.next_step === 'pending') return { status: 'error', message: 'Your account is waiting for an administrator to approve it.' }
    if (reply.next_step) return { status: 'error', message: 'This account needs to set up two-step verification first. Use "Sign in with browser".' }
    if (!reply.token) return { status: 'error', message: "The server didn't return a sign-in token. Try \"Sign in with browser\"." }
    this.challenge = ''
    this.store.setAuth({ kind: 'token', token: reply.token })
    if (this.server?.config.features.auth_sessions) {
      // Trade the short-lived token for one that can be renewed.
      const renewable = await this.post<TokenReply>('/api/v1/auths/sessions', { name: this.deviceName() }, reply.token)
      this.store.setAuth(this.sessionFrom(renewable))
    }
    return { status: 'ok', user: await this.finish() }
  }

  private deviceName(): string { return `${app.getName()} on ${hostname()}`.slice(0, 100) }

  private async attempt(run: () => Promise<SignInResult>): Promise<SignInResult> {
    try {
      return await run()
    } catch (e) {
      this.store.setAuth(null)
      this.user = null
      return { status: 'error', message: describe(e) }
    }
  }

  signIn(credentials: Credentials): Promise<SignInResult> {
    return this.attempt(async () => {
      switch (credentials.method) {
        case 'apikey':
          this.store.setAuth({ kind: 'apikey', token: credentials.key.trim() })
          return { status: 'ok', user: await this.finish() }
        case 'ldap':
          return this.accept(await this.post('/api/v1/auths/ldap', { user: credentials.user, password: credentials.password }))
        case 'password':
          return this.accept(await this.post('/api/v1/auths/signin', { email: credentials.email.trim(), password: credentials.password }))
        case 'none': // Servers run with WEBUI_AUTH=false sign everyone in to one account.
          return this.accept(await this.post('/api/v1/auths/signin', { email: '', password: '' }))
      }
    })
  }

  async verifyCode(code: string, recovery: boolean): Promise<SignInResult> {
    try {
      return await this.accept(await this.post('/api/v1/auths/mfa/verify', {
        challenge_token: this.challenge, code: code.trim(), recovery
      }))
    } catch (e) {
      return { status: 'error', message: describe(e) }
    }
  }

  browserSignIn(): Promise<SignInResult> {
    this.cancelBrowserSignIn()
    return this.attempt(() => this.server?.config.features.auth_sessions ? this.systemBrowserSignIn() : this.windowSignIn())
  }

  cancelBrowserSignIn(): void {
    this.cancelBrowser?.()
    this.cancelBrowser = null
  }

  /** Recent servers: sign in with the normal browser, which hands a one-time code back to this computer. */
  private async systemBrowserSignIn(): Promise<SignInResult> {
    const state = randomBytes(32).toString('base64url')
    const verifier = randomBytes(48).toString('base64url')
    const listener = createServer()
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(0, '127.0.0.1', resolve)
    })
    try {
      const redirect = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/callback`
      const { session_id } = await this.post<{ session_id: string }>('/api/v1/auths/sessions/requests', {
        name: this.deviceName(),
        redirect_uri: redirect,
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url')
      })
      const code = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Sign-in timed out. Try again.')), 600_000)
        this.cancelBrowser = () => { clearTimeout(timer); reject(new Error('Sign-in was cancelled.')) }
        listener.on('request', (request, response) => {
          const url = new URL(request.url ?? '/', redirect)
          const value = url.searchParams.get('code')
          const good = url.pathname === '/callback' && !!value && url.searchParams.get('state') === state
          response.writeHead(good ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
          response.end(`<!doctype html><title>${app.getName()}</title><body style="font:16px system-ui;display:grid;place-items:center;height:90vh">` +
            `<p>${good ? `You're signed in. You can close this tab and go back to ${app.getName()}.` : "That sign-in link isn't valid."}</p>`)
          if (good) { clearTimeout(timer); resolve(value) }
        })
        void shell.openExternal(`${this.server!.url}/auth/sessions/${encodeURIComponent(session_id)}`)
      })
      this.store.setAuth(this.sessionFrom(await this.post<TokenReply>('/api/v1/auths/sessions/exchange', {
        session_id, code, code_verifier: verifier, redirect_uri: redirect
      })))
      return { status: 'ok', user: await this.finish() }
    } finally {
      this.cancelBrowser = null
      listener.close()
    }
  }

  /** Older servers: show their own sign-in page in a window and pick up the token it stores. */
  private async windowSignIn(): Promise<SignInResult> {
    const base = this.server!.url
    const ses = this.prepare(session.fromPartition(`sign-in-${randomUUID()}`))
    denyPermissions(ses)
    // Identity providers refuse sign-ins from browsers that announce themselves as embedded.
    ses.setUserAgent(ses.getUserAgent().replace(/ (Electron|webui-client|WebUIClient)\/\S+/gi, ''))
    const window = new BrowserWindow({
      width: 520, height: 740, title: `Sign in to ${this.server!.config.name}`, autoHideMenuBar: true,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    confineToWeb(window.webContents)
    try {
      const token = await new Promise<string>((resolve, reject) => {
        const timer = setInterval(async () => {
          if (window.isDestroyed()) return
          const cookies = await ses.cookies.get({ url: base, name: 'token' }).catch(() => [])
          let found = cookies[0]?.value
          if (!found && window.webContents.getURL().startsWith(new URL(base).origin + '/')) {
            found = await window.webContents.executeJavaScript('localStorage.getItem("token")').catch(() => null)
          }
          if (found && found !== 'undefined') { clearInterval(timer); resolve(found) }
        }, 600)
        const cancel = (): void => { clearInterval(timer); reject(new Error('Sign-in was cancelled.')) }
        window.on('closed', cancel)
        this.cancelBrowser = cancel
        window.loadURL(`${base}/auth`).catch(() => { /* redirects abort the first load */ })
      })
      this.store.setAuth({ kind: 'token', token })
      return { status: 'ok', user: await this.finish() }
    } finally {
      this.cancelBrowser = null
      if (!window.isDestroyed()) window.destroy()
      void ses.clearStorageData()
    }
  }

  async signOut(): Promise<void> {
    this.live.stop()
    const auth = this.store.getAuth()
    for (const controller of this.streams.values()) controller.abort()
    this.store.setAuth(null)
    this.user = null
    // End it on the server too, but never hold up signing out here.
    if (auth?.kind === 'session') {
      await this.send('/api/v1/auths/signout', {
        method: 'POST', headers: { Authorization: `Bearer ${auth.token}` }, signal: AbortSignal.timeout(4000)
      }).catch(() => {})
    }
  }
}

export { describe }
