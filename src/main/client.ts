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

/** Takes the place of the address in a redirect that isn't followed. */
const REFUSED = 'x-refused-redirect'

/** The server passed a request on to another address, where it was not sent. */
class Redirected extends HttpError {
  constructor(readonly to: string) {
    super(0, `The server redirects to ${new URL(to).origin}. If that is your server's address, connect to it instead.`)
  }
}

/** The address of a server, from that of its config. */
const baseOf = ({ origin, pathname }: URL): string | undefined => {
  const path = /^(.*)\/api\/config\/?$/.exec(pathname)?.[1]
  return path === undefined ? undefined : origin + path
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
  readonly live = new LiveConnection((url, init) => this.ask(this.ses, url, init), () => this.freshToken())

  private ses: Session
  /** For requests that must not be repeated; see `once`. */
  private single: Session
  private singles = 0
  private failedCertificates = new Map<string, CertificateProblem>()
  /**
   * Counts up with every sign-in, sign-out and change of server. Whatever waits for the server compares it before
   * and after, because the answer may be about a sign-in, or even a server, that is no longer the current one.
   */
  private era = 0
  private refreshing: { era: number; done: Promise<void> } | null = null
  /** For each `probe` that is on its way, every address the server has sent it on to. Chromium doesn't say where it ended up. */
  private trails = new Set<string[]>()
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
    // Chromium would send the sign-in, and often what was being sent, along to wherever a redirect leads.
    // Without an address it takes the redirect for an ordinary answer, and `ask` turns that into an error.
    ses.webRequest.onHeadersReceived(({ url, statusCode, responseHeaders = {} }, callback) => {
      const location = Object.entries(responseHeaders).find(([key]) => key.toLowerCase() === 'location')?.[1][0]
      if (location === undefined || statusCode < 300 || statusCode > 399) return callback({})
      const to = URL.parse(location, url)
      if (to?.origin === new URL(url).origin) {
        for (const trail of this.trails) if (trail.at(-1) === url) trail.push(to.href)
        return callback({})
      }
      const others = Object.entries(responseHeaders).filter(([key]) => key.toLowerCase() !== 'location')
      callback({ responseHeaders: { ...Object.fromEntries(others), ...(to ? { [REFUSED]: [to.href] } : {}) } })
    })
    return ses
  }

  /** For pages that aren't ours: it has none of our sign-in, but trusts the same certificates. */
  guestSession(name: string): Session {
    const ses = this.prepare(session.fromPartition(`${name}-${randomUUID()}`))
    denyPermissions(ses)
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

  /** Every request to the server goes through here. Redirects are only followed within the same server. */
  private async ask(ses: Session, url: string, init: RequestInit): Promise<Response> {
    const response = await ses.fetch(url, { ...init, credentials: 'omit', cache: 'no-store' })
    const to = response.headers.get(REFUSED)
    if (to === null) return response
    void response.body?.cancel()
    throw new Redirected(to)
  }

  private send(path: string, init: RequestInit = {}, base = this.server?.url): Promise<Response> {
    if (!base) throw new HttpError(0, 'Not connected to a server.')
    const target = new URL(base + path)
    if (target.origin !== new URL(base).origin) throw new HttpError(0, 'Refused a request outside the server.')
    const once = init.method === 'POST' && (path === '/api/chat/completions' || path === '/api/v1/chats/new')
    return once ? this.once(target.href, init) : this.ask(this.ses, target.href, init)
  }

  /** One of an artifact's own files. Its address is the sign-in to it, so nothing of ours goes along. */
  artifactFile(path: string, init: RequestInit): Promise<Response> {
    return this.send(path, { ...init, redirect: 'error' })
  }

  /** Whether this computer reaches a site without a proxy. */
  async isDirect(url: string): Promise<boolean> {
    return (await this.ses.resolveProxy(url)) === 'DIRECT'
  }

  /**
   * When a connection it has used before breaks, Chromium quietly sends the request again, up to several times.
   * That would start several replies or chats. It never does so on a new connection, so these get one each.
   */
  private async once(url: string, init: RequestInit): Promise<Response> {
    const { single } = this
    if (!this.singles++) await single.closeAllConnections()
    try {
      return await this.ask(single, url, init)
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

  /** How we are signed in, as long as that is still the sign-in from `era`. */
  private authFrom(era: number): Auth {
    const auth = this.store.getAuth()
    if (!auth) throw new HttpError(401, 'You are signed out.')
    this.mustBe(era)
    return auth
  }

  private mustBe(era: number): void {
    if (era !== this.era) throw new HttpError(401, 'That was for an earlier sign-in.')
  }

  /** The token to use now, renewed first if it is about to run out. */
  private async freshToken(): Promise<string> {
    const { era } = this
    const auth = this.authFrom(era)
    if (auth.kind !== 'session' || auth.expiresAt - Date.now() / 1000 >= (auth.margin ?? 60)) return auth.token
    await this.refresh(auth.token)
    return this.authFrom(era).token
  }

  /** A signed-in request, renewing the session when it has run out. */
  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const { era } = this
    const base = this.server?.url
    const token = await this.freshToken()
    const auth = this.authFrom(era)
    const attempt = (token: string): Promise<Response> =>
      this.send(path, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } }, base)

    const response = await attempt(token)
    this.authFrom(era)
    if (response.status !== 401) return response
    // Open WebUI also answers 401 for things that don't exist, so ask it whether the sign-in itself is bad.
    const check = await this.send('/api/v1/auths/', { headers: { Authorization: `Bearer ${token}` } }, base)
    this.authFrom(era)
    if (check.status !== 401) return response
    if (auth.kind === 'session') {
      await this.refresh(token)
      return attempt(this.authFrom(era).token)
    }
    // Some servers don't let API keys read the profile; that alone doesn't mean the key is bad.
    if (auth.kind === 'apikey') return response
    this.expire()
    throw new HttpError(401, 'Your sign-in has expired.')
  }

  /** `stale` is the token the caller found lacking; if it has already been replaced there is nothing to do. */
  private refresh(stale: string): Promise<void> {
    const { era } = this
    if (this.refreshing?.era === era) return this.refreshing.done
    const done = (async () => {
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
        if (era !== this.era) return
        this.store.setAuth(this.sessionFrom(reply))
        this.live.renew()
      } catch (e) {
        if (era !== this.era) return
        if (e instanceof HttpError && (e.status === 401 || e.status === 403)) {
          this.expire()
          throw new HttpError(401, 'Your sign-in has expired.')
        }
        throw e
      }
    })().finally(() => { if (this.refreshing?.done === done) this.refreshing = null })
    this.refreshing = { era, done }
    return done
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

  async upload(name: string, type: string, bytes: ArrayBuffer, read: boolean): Promise<unknown> {
    const boundary = `----webui-client-${randomUUID()}`
    const safeName = name.replace(/[\r\n]/g, ' ').replace(/"/g, '%22')
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
      `Content-Type: ${/^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : 'application/octet-stream'}\r\n\r\n`
    const body = Buffer.concat([Buffer.from(head), Buffer.from(bytes), Buffer.from(`\r\n--${boundary}--\r\n`)])
    return this.json(await this.fetch(`/api/v1/files/${read ? '' : '?process=false'}`, {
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
    const saved = this.store.serverUrl
    // The sign-in stays if it is the saved address that leads there.
    if (found.url !== saved && candidates.includes(saved) && new URL(found.url).origin === new URL(saved).origin) {
      this.live.stop()
      this.store.serverUrl = found.url
    } else if (found.url !== saved) {
      this.era++
      this.cancelBrowserSignIn()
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
    let response: Response
    const trail = [new URL(`${url}/api/config`).href]
    this.trails.add(trail)
    try {
      response = await this.send('/api/config', { signal: AbortSignal.any([stop, AbortSignal.timeout(12_000)]) }, url)
    } catch (e) {
      if (!(e instanceof Redirected)) throw e
      const from = new URL(url)
      const to = new URL(e.to)
      if (from.protocol === 'https:' && to.protocol === 'http:') {
        throw new HttpError(0, 'That address redirects to an unencrypted one. If you trust it, type it out with http://.')
      }
      // http → https on the same host, so sign-in goes there encrypted. Any other address could be anyone's.
      const base = baseOf(to)
      if (from.protocol === 'http:' && to.protocol === 'https:' && to.hostname === from.hostname && base !== undefined) {
        return this.probe(base, stop)
      }
      throw e
    } finally {
      this.trails.delete(trail)
    }
    const config = await this.json<ServerConfig>(response).catch(() => null)
    if (!config || typeof config !== 'object' || !config.features) {
      throw new HttpError(response.status, "Something answered there, but it isn't an Open WebUI server.")
    }
    // It may have moved to another path. Going there by way of the redirect would turn a sign-in into an ordinary GET.
    return { url: baseOf(new URL(trail.at(-1)!)) ?? url, config }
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
    const { era } = this
    try {
      return await this.finish(era)
    } catch (e) {
      if (era !== this.era) return null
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
  private async finish(era: number): Promise<User> {
    const auth = this.authFrom(era)
    let user: User
    try {
      user = await this.json<User>(await this.fetch('/api/v1/auths/'))
    } catch (e) {
      this.mustBe(era)
      if (auth.kind !== 'apikey') throw e
      // The key may be barred from the profile but still good for models.
      await this.json(await this.fetch('/api/models'))
      user = { id: '', name: 'API key', email: '', role: 'user' }
    }
    this.mustBe(era)
    this.user = user
    if (user.role === 'pending') {
      this.store.setAuth(null)
      this.user = null
      throw new HttpError(403, 'Your account is waiting for an administrator to approve it.')
    }
    const config = await this.json<ServerConfig>(await this.fetch('/api/config')).catch(() => null)
    this.mustBe(era)
    if (config?.features && this.server) this.server = { ...this.server, config }
    // The server doesn't take API keys here; without this, replies are followed by asking for them.
    if (this.server && auth.kind !== 'apikey' && runsReplies(this.server.config.version)) this.live.start(this.server.url)
    return user
  }

  private async accept(reply: TokenReply, era: number): Promise<SignInResult> {
    this.mustBe(era)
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
      this.mustBe(era)
      this.store.setAuth(this.sessionFrom(renewable))
    }
    return { status: 'ok', user: await this.finish(era) }
  }

  private deviceName(): string { return `${app.getName()} on ${hostname()}`.slice(0, 100) }

  private async attempt(run: (era: number) => Promise<SignInResult>): Promise<SignInResult> {
    const era = ++this.era
    try {
      return await run(era)
    } catch (e) {
      if (era !== this.era) return { status: 'error', message: 'Sign-in was cancelled.' }
      this.store.setAuth(null)
      this.user = null
      return { status: 'error', message: describe(e) }
    }
  }

  signIn(credentials: Credentials): Promise<SignInResult> {
    return this.attempt(async (era) => {
      switch (credentials.method) {
        case 'apikey':
          this.store.setAuth({ kind: 'apikey', token: credentials.key.trim() })
          return { status: 'ok', user: await this.finish(era) }
        case 'ldap':
          return this.accept(await this.post('/api/v1/auths/ldap', { user: credentials.user, password: credentials.password }), era)
        case 'password':
          return this.accept(await this.post('/api/v1/auths/signin', { email: credentials.email.trim(), password: credentials.password }), era)
        case 'none': // Servers run with WEBUI_AUTH=false sign everyone in to one account.
          return this.accept(await this.post('/api/v1/auths/signin', { email: '', password: '' }), era)
      }
    })
  }

  async verifyCode(code: string, recovery: boolean): Promise<SignInResult> {
    const era = ++this.era
    try {
      return await this.accept(await this.post('/api/v1/auths/mfa/verify', {
        challenge_token: this.challenge, code: code.trim(), recovery
      }), era)
    } catch (e) {
      return { status: 'error', message: describe(e) }
    }
  }

  browserSignIn(): Promise<SignInResult> {
    this.cancelBrowserSignIn()
    return this.attempt((era) => this.server?.config.features.auth_sessions ? this.systemBrowserSignIn(era) : this.windowSignIn(era))
  }

  cancelBrowserSignIn(): void {
    this.cancelBrowser?.()
    this.cancelBrowser = null
  }

  /** Recent servers: sign in with the normal browser, which hands a one-time code back to this computer. */
  private async systemBrowserSignIn(era: number): Promise<SignInResult> {
    const base = this.server!.url
    let cancel: (() => void) | null = null
    const state = randomBytes(32).toString('base64url')
    const verifier = randomBytes(48).toString('base64url')
    const listener = createServer()
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(0, '127.0.0.1', resolve)
    })
    try {
      this.mustBe(era)
      const redirect = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/callback`
      const { session_id } = await this.post<{ session_id: string }>('/api/v1/auths/sessions/requests', {
        name: this.deviceName(),
        redirect_uri: redirect,
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url')
      })
      this.mustBe(era)
      const code = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Sign-in timed out. Try again.')), 600_000)
        this.cancelBrowser = cancel = () => { clearTimeout(timer); reject(new Error('Sign-in was cancelled.')) }
        listener.on('request', (request, response) => {
          const url = new URL(request.url ?? '/', redirect)
          const value = url.searchParams.get('code')
          const good = url.pathname === '/callback' && !!value && url.searchParams.get('state') === state
          response.writeHead(good ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' })
          response.end(`<!doctype html><title>${app.getName()}</title><body style="font:16px system-ui;display:grid;place-items:center;height:90vh">` +
            `<p>${good ? `You're signed in. You can close this tab and go back to ${app.getName()}.` : "That sign-in link isn't valid."}</p>`)
          if (good) { clearTimeout(timer); resolve(value) }
        })
        void shell.openExternal(`${base}/auth/sessions/${encodeURIComponent(session_id)}`)
      })
      this.mustBe(era)
      const reply = await this.post<TokenReply>('/api/v1/auths/sessions/exchange', {
        session_id, code, code_verifier: verifier, redirect_uri: redirect
      })
      this.mustBe(era)
      this.store.setAuth(this.sessionFrom(reply))
      return { status: 'ok', user: await this.finish(era) }
    } finally {
      if (this.cancelBrowser === cancel) this.cancelBrowser = null
      listener.close()
    }
  }

  /** Older servers: show their own sign-in page in a window and pick up the token it stores. */
  private async windowSignIn(era: number): Promise<SignInResult> {
    const base = this.server!.url
    let cancel: (() => void) | null = null
    const ses = this.guestSession('sign-in')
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
        this.cancelBrowser = cancel = () => { clearInterval(timer); reject(new Error('Sign-in was cancelled.')) }
        window.on('closed', cancel)
        window.loadURL(`${base}/auth`).catch(() => { /* redirects abort the first load */ })
      })
      this.mustBe(era)
      this.store.setAuth({ kind: 'token', token })
      return { status: 'ok', user: await this.finish(era) }
    } finally {
      if (this.cancelBrowser === cancel) this.cancelBrowser = null
      if (!window.isDestroyed()) window.destroy()
      void ses.clearStorageData()
    }
  }

  async signOut(): Promise<void> {
    this.era++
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
