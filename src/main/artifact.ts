import { WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { join } from 'node:path'
import { isArtifactId, type Artifact, type ArtifactTool, type Never, type Site } from '../shared/artifacts'
import type { ArtifactNews, ArtifactPage, Look, Place } from '../shared/types'
import { HttpError, type Client } from './client'
import { Gate } from './gate'
import { isPublic, siteOf, whyNever } from './sites'
import type { Store } from './store'

/** Exists only in an artifact's session, where it is the only thing that isn't behind the gate. */
export const SCHEME = 'yavlo-artifact'
/** Our own page for holding an artifact. */
const HOST = `${SCHEME}://host/`
/** The artifact's files. This process fetches them, so the page needs no connection to the server either. */
const FILES = `${SCHEME}://files`
const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups'
/** How long after a click or a key press a page may open a link or save a file. */
const HANDS_ON = 5000
/** How many sites one page gets to ask about. */
const MOST_SITES = 100

/**
 * Paper is white, so a dark artifact turns light while it prints, also when a button of its own started that.
 * Runs in the artifact's page, where Open WebUI keeps the theme in this attribute.
 */
const PRINT_LIGHT = `{
  const { dataset } = document.documentElement
  let theme
  addEventListener('beforeprint', () => { theme = dataset.theme; if (theme === 'dark') dataset.theme = 'light' })
  addEventListener('afterprint', () => { if (theme === 'dark') dataset.theme = theme })
}`

/**
 * Sends links and forms that lead out of the artifact to a new window, where `setWindowOpenHandler` hears of them.
 * Anywhere else Chromium would turn them down by itself, and leave an error where the artifact was. Runs in the
 * artifact's page, which has nothing to gain from getting around it.
 */
const linksOut = (base: string): string => `{
  const leads = (url) => !new URL(url, document.baseURI).href.startsWith(${JSON.stringify(base)})
  addEventListener('click', (event) => {
    const link = event.composedPath().find((node) => node.localName === 'a' && node.href)
    if (link && !link.target && leads(link.href)) link.target = '_blank'
  }, true)
  addEventListener('submit', ({ target: form, submitter }) => {
    if (leads(submitter?.getAttribute('formaction') ?? form.getAttribute('action') ?? '')) form.target = '_blank'
  }, true)
}`

const attribute = (text: string): string => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

interface Shown {
  key: string
  view: WebContentsView
  /** Where the artifact's own files are on the server. The address works as the sign-in to them, and to nothing else. */
  path: string
  /** The same, as its page sees them. */
  base: string
  /** It has tools, so its page may learn things that mustn't leave: no other site can be allowed. */
  closed: boolean
  /** Other sites that it wanted to connect to, or that the person has decided about. */
  sites: Map<string, Site>
  /** What the choices about them are kept under. They are for one version. */
  saved: { artifact: string; version: string }
  /** There is news about the sites on its way. */
  telling?: ReturnType<typeof setTimeout>
  /** When the person last clicked or typed in it, unless that has been used up. */
  touched: number
}

/**
 * Shows one artifact beside the chat, in a view that shares nothing with the app's window. The artifact runs in a
 * sandboxed frame without an origin, in its own process, inside an empty page of ours. Its session has no cookies and
 * no tokens, and no permissions either. It has no way to call this process: its messages go through
 * src/preload/artifact.ts to the window, which decides what to do about them.
 *
 * It connects to nothing but its own files until the person allows a site. Three things see to that, and each would
 * do for most of what a page can try:
 * - Chromium keeps its pages to a list of sites (`Connection-Allowlist`). Only this also stops calls (WebRTC) and
 *   looking up names, either of which can carry something off without any request.
 * - `mayRequest` sees each request, turns it down, and tells the person where it was going.
 * - The session has no other way out than the gate, which also makes sure that a name leads out to the internet.
 */
export class ArtifactView {
  news: (news: ArtifactNews) => void = () => {}
  /** For the menu of a right-click; `open` is for the links in it. */
  onContents: (contents: WebContents, open: (url: string) => void) => void = () => {}

  private shown: Shown | null = null
  /** Goes up whenever what is on its way is no longer wanted. */
  private turn = 0
  private look: Look = { theme: 'light', language: 'en', font: '', fontSize: '' }
  private guest: { server: string; ses: Session } | null = null
  private gate = new Gate((host, port) => this.reach(host, port))
  /** Sites that turned out to lead where no artifact may go. */
  private refused = new Map<string, Never>()

  constructor(
    private client: Client, private store: Store, private window: () => BrowserWindow | null,
    private addressesOf = async (host: string) => (await lookup(host, { all: true })).map(({ address }) => address)
  ) {}

  async open(key: string, id: string, look: Look): Promise<ArtifactPage> {
    this.close()
    const turn = this.turn
    const server = this.client.server?.url
    if (!server || !isArtifactId(id)) throw new HttpError(0, "That isn't an artifact.")
    const { origin } = new URL(server)
    const { version_id, data } = await this.client.request('GET', `/api/v1/artifacts/${id}`) as Artifact
    // Exactly the version that the choices below are for, also if there is a new one by now.
    const page = await this.client.request('POST', `/api/v1/artifacts/${id}/view`, { origin, ...(version_id && { version_id }) }) as
      { path?: string; closed?: boolean; tools?: ArtifactTool[]; state?: Record<string, unknown> }
    if (!/^\/api\/v1\/artifacts\/view\/[^/?#\\]+\/$/.test(page.path ?? '')) throw new HttpError(0, "The server's answer about this artifact makes no sense.")
    const tools = page.tools ?? []
    const session = await this.session(server)
    const window = this.window()
    if (turn !== this.turn || !window || this.client.server?.url !== server) throw new HttpError(0, 'This artifact was closed.')

    const view = new WebContentsView({
      webPreferences: {
        session, preload: join(import.meta.dirname, '../preload/artifact.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false, safeDialogs: true, spellcheck: false,
        // Lets attempts to connect without encryption get as far as `mayRequest`, which turns down all of them and
        // can say so. Otherwise they would fail without a word.
        allowRunningInsecureContent: true,
        // One that opens during a reply must not take the keyboard from someone who is typing.
        focusOnNavigation: false
      }
    })
    const shown: Shown = {
      key, view, path: page.path!, base: FILES + page.path,
      // The server says which pages are; one that has tools counts in any case.
      closed: page.closed !== false || tools.length > 0, touched: 0, sites: new Map(),
      saved: {
        artifact: [server, this.client.user?.id, id].join(' '),
        version: createHash('sha256').update(JSON.stringify([version_id, data])).digest('hex')
      }
    }
    const { allowed, blocked } = this.store.siteChoices(shown.saved.artifact, shown.saved.version)
    for (const name of [...allowed, ...blocked]) {
      const never = this.whyNever(shown, name)
      shown.sites.set(name, { name, choice: never || blocked.includes(name) ? 'blocked' : 'allowed', ...(never && { never }) })
    }
    this.shown = shown
    this.guard(shown)
    this.onContents(view.webContents, (url) => {
      shown.touched = Date.now() // Choosing it from the menu is as good as a click.
      this.link(shown, url)
    })
    view.setVisible(false)
    view.setBackgroundColor(look.theme === 'dark' ? '#171717' : '#ffffff')
    window.contentView.addChildView(view)
    this.look = look
    this.client.live.watch(id)
    view.webContents.loadURL(HOST).catch(() => {})
    return { tools, state: page.state ?? {}, sites: [...shown.sites.values()] }
  }

  place(place: Place | null): void {
    const window = this.window()
    if (!this.shown || !window) return
    const { view } = this.shown
    if (!place) {
      // Otherwise what is typed next would still go to the page.
      if (view.webContents.isFocused()) window.webContents.focus()
      return view.setVisible(false)
    }
    const zoom = window.webContents.getZoomFactor()
    const [left, top, right, bottom] = [place.x, place.y, place.x + place.width, place.y + place.height].map((n) => Math.round(n * zoom)) as [number, number, number, number]
    view.setBounds({ x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) })
    view.webContents.setZoomFactor(zoom)
    view.setVisible(true)
  }

  async picture(): Promise<string | null> {
    const contents = this.shown?.view.webContents
    if (!contents) return null
    const image = await contents.capturePage()
    return image.isEmpty() ? null : image.toDataURL()
  }

  /** From the window to the artifact's page. */
  tell(key: string, page: number, message: { type: string; context?: Look }): void {
    if (this.shown?.key !== key) return
    if (message.type === 'context' && message.context) this.look = message.context
    this.shown.view.webContents.send('artifact', page, message)
  }

  /** From the artifact's page to the window. `sender` has to be our own page around it. */
  hear(sender: Electron.WebFrameMain | null, news: { type: 'connect'; page: number; path: string } | { type: 'message'; page: number; data: unknown }): void {
    const { shown } = this
    if (!shown || !sender || sender !== shown.view.webContents.mainFrame) return
    if (news.type === 'connect') {
      // Only the artifact's own page knows its address.
      if (news.path.startsWith(new URL(shown.base).pathname)) this.news({ key: shown.key, type: 'connect', page: news.page })
    } else if (news.data && typeof news.data === 'object') {
      this.news({ key: shown.key, type: 'message', page: news.page, data: news.data as Record<string, unknown> })
    }
  }

  /** What the person says about sites: it may connect to them, it may not, or it has to ask again. */
  choose(key: string, names: string[], choice: Site['choice']): void {
    const { shown } = this
    if (shown?.key !== key) return
    for (const name of names) {
      const site = shown.sites.get(name)
      if (!site || (choice === 'allowed' && site.never)) continue
      if (choice) site.choice = choice
      else shown.sites.delete(name)
    }
    if (choice !== 'allowed') this.gate.drop()
    this.remember(shown)
  }

  private remember({ sites, saved }: Shown): void {
    const those = (choice: Site['choice']): string[] => [...sites.values()].filter((site) => site.choice === choice).map((site) => site.name)
    this.store.saveSiteChoices(saved.artifact, { version: saved.version, allowed: those('allowed'), blocked: those('blocked') })
  }

  /** Opens the system's print dialog for the artifact alone, as a print button in its page does. */
  async print(key: string): Promise<void> {
    await this.frame(key).executeJavaScript('window.print()', true)
  }

  pdf(key: string): Promise<Buffer> {
    return this.frame(key).printToPDF({ printBackground: true, preferCSSPageSize: true })
  }

  close(): void {
    this.turn++
    this.client.live.watch(null)
    const { shown } = this
    if (!shown) return
    this.shown = null
    this.gate.drop()
    const window = this.window()
    if (window && !window.isDestroyed()) {
      if (shown.view.webContents.isFocused()) window.webContents.focus()
      window.contentView.removeChildView(shown.view)
    }
    shown.view.webContents?.close() // Already gone if the whole window is.
  }

  /** Everything that artifacts get without a connection: the page around them, and their own files. */
  private async answer({ url, method, headers }: Request): Promise<Response> {
    const { shown } = this
    const server = this.client.server?.url
    if (!shown || !server) return new Response(null, { status: 404 })
    if (url === HOST) return this.hostPage(shown)
    const { pathname, search } = new URL(url)
    // Read again the way it will be used, where "\" is one more way to write "/".
    const { href } = new URL(server + pathname + search)
    if (!/^(GET|HEAD)$/.test(method) || !url.startsWith(shown.base) || !href.startsWith(server + shown.path)) return new Response(null, { status: 403 })
    const range = headers.get('range')
    const file = await this.client.artifactFile(href.slice(server.length), { method, headers: range ? { range } : {} })
    const kept = ['content-type', 'content-range', 'accept-ranges', ...(file.headers.has('content-encoding') ? [] : ['content-length'])]
    return new Response(file.body, {
      status: file.status,
      headers: {
        ...Object.fromEntries(kept.flatMap((name) => (file.headers.has(name) ? [[name, file.headers.get(name)!]] : []))),
        // The page has no origin, so even its own files are another site's to it.
        'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin',
        'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
        'connection-allowlist': allowlist(shown)
      }
    })
  }

  /** The empty page around the artifact. Being the parent of its frame is what makes the artifact take it for the app. */
  private hostPage(shown: Shown): Response {
    const sandbox = shown.closed ? SANDBOX : `${SANDBOX} allow-downloads`
    return new Response(
      '<!doctype html><style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style>' +
      `<iframe title="Artifact" src="${attribute(`${shown.base}?${new URLSearchParams({ ...this.look })}`)}" ` +
      `sandbox="${sandbox}" referrerpolicy="no-referrer"></iframe>`,
      { headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; frame-src ${FILES}/; base-uri 'none'; form-action 'none'`
      } }
    )
  }

  private async session(server: string): Promise<Session> {
    if (this.guest?.server === server) {
      // Nothing that one artifact left behind is there for the next.
      await Promise.all([this.guest.ses.clearStorageData(), this.guest.ses.clearCache()])
      return this.guest.ses
    }
    const ses = this.client.guestSession(`artifact-${randomUUID()}`)
    ses.setSpellCheckerEnabled(false) // It would download a dictionary.
    // Without the exception for this computer that Chromium makes by itself.
    await ses.setProxy({ mode: 'fixed_servers', proxyRules: `socks5://127.0.0.1:${await this.gate.start()}`, proxyBypassRules: '<-loopback>' })
    ses.protocol.handle(SCHEME, (request) => this.answer(request))
    ses.webRequest.onBeforeRequest(({ url, resourceType, webContentsId }, callback) => {
      const { shown } = this
      const theirs = webContentsId === undefined || webContentsId === shown?.view.webContents.id
      callback({ cancel: !shown || !theirs || !this.mayRequest(shown, url, resourceType === 'mainFrame') })
    })
    // A page from an allowed site, in a frame of the artifact, is kept to the same list.
    ses.webRequest.onHeadersReceived(({ url, responseHeaders = {} }, callback) => {
      if (!this.shown || !/^https?:/i.test(url)) return callback({})
      const others = Object.entries(responseHeaders).filter(([name]) => name.toLowerCase() !== 'connection-allowlist')
      callback({ responseHeaders: { ...Object.fromEntries(others), 'Connection-Allowlist': [allowlist(this.shown)] } })
    })
    ses.on('will-download', (event) => { if (this.shown?.closed !== false || !this.handsOn(this.shown)) event.preventDefault() })
    this.guest = { server, ses }
    return ses
  }

  private mayRequest(shown: Shown, url: string, main: boolean): boolean {
    if (/^(blob|data|devtools):/i.test(url) || (main && url === HOST) || url.startsWith(shown.base)) return true
    const name = siteOf(url)
    if (!name) return false
    if (!shown.sites.has(name) && shown.sites.size < MOST_SITES) {
      const never = this.whyNever(shown, name)
      shown.sites.set(name, { name, choice: null, ...(never && { never }) })
      this.tellSites(shown)
    }
    return mayReach(shown.sites.get(name))
  }

  private whyNever({ closed }: Shown, name: string): Never | undefined {
    const why = whyNever(name) ?? this.refused.get(name)
    if (why) return why
    if (name.replace('http://', '').split(':')[0] === new URL(this.client.server!.url).hostname) return 'server'
    return closed ? 'tools' : undefined
  }

  /** For the gate: the addresses of a site that may be reached. */
  private async reach(host: string, port: number): Promise<string[]> {
    const { shown } = this
    const url = `https://${host}:${port}/`
    const site = shown?.sites.get(siteOf(url) ?? '')
    if (!shown || !site || !mayReach(site)) throw new Error('Not allowed.')
    // A proxy looks names up itself, and what it finds can't be checked. Going around it isn't what its owner wants.
    const direct = await this.client.isDirect(url)
    const addresses = direct ? await this.addressesOf(host) : []
    if (!direct || !addresses.every(isPublic)) {
      site.never = direct ? 'network' : 'proxy'
      site.choice = null
      this.refused.set(site.name, site.never)
      this.remember(shown)
      this.tellSites(shown)
    }
    if (shown !== this.shown || !mayReach(site)) throw new Error('Not allowed.')
    return addresses
  }

  /** A page can want a lot at once, so this waits a moment for the rest. */
  private tellSites(shown: Shown): void {
    shown.telling ??= setTimeout(() => {
      shown.telling = undefined
      if (shown === this.shown) this.news({ key: shown.key, type: 'sites', sites: [...shown.sites.values()] })
    }, 150)
  }

  private guard(shown: Shown): void {
    const { view, base } = shown
    const contents = view.webContents
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    const touch = (): void => { shown.touched = Date.now() }
    contents.on('before-mouse-event', (_event, { type }) => { if (type === 'mouseDown' || type === 'mouseUp') touch() })
    contents.on('before-input-event', (_event, { type }) => { if (type === 'keyDown') touch() })

    // The artifact stays where it is; its links open in the real browser. One that a script follows is turned down
    // before anything else here hears of it, and the artifact has to start over.
    let leaving = ''
    let asked = false
    contents.on('did-start-navigation', ({ url, isSameDocument, frame }) => {
      if (isSameDocument || !frame?.parent || url.startsWith(base)) return
      // A frame inside the artifact, whose page is up to the person like anything else that it loads.
      if (frame.parent !== contents.mainFrame) return void this.mayRequest(shown, url, false)
      leaving = url
      asked = this.handsOn(shown)
      this.link(shown, url)
      shown.touched = 0
    })
    contents.on('did-frame-navigate', (_event, url, _status, _text, isMainFrame, processId, routingId) => {
      const frame = contents.mainFrame.frames[0]
      if (!isMainFrame && url.startsWith(base) && frame?.routingId === routingId && frame.processId === processId) frame.executeJavaScript(linksOut(base)).catch(() => {})
    })
    contents.on('will-frame-navigate', (event) => {
      if (event.url.startsWith(base) && !event.isMainFrame) return
      // It may have frames of its own, such as a video from a site that is allowed. `mayRequest` decides about those.
      const inside = !event.isMainFrame && !!event.frame && event.frame.parent !== contents.mainFrame
      if (inside && /^(https?|about|blob|data):/i.test(event.url)) return
      event.preventDefault()
      if (!inside && !event.isMainFrame) this.link(shown, event.url)
    })
    contents.on('will-redirect', (event) => {
      if (event.isMainFrame || (event.frame?.parent === contents.mainFrame && !event.url.startsWith(base))) event.preventDefault()
    })
    contents.setWindowOpenHandler(({ url }) => { this.link(shown, url); return { action: 'deny' } })
    contents.on('will-prevent-unload', (event) => event.preventDefault())

    const failed = (message: string): void => { if (this.shown === shown) this.news({ key: shown.key, type: 'failed', message }) }
    contents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
      if (!isMainFrame && code !== -3 && url.startsWith(base)) failed("Couldn't load this artifact from the server.")
      if (isMainFrame || !leaving || url !== leaving) return
      leaving = ''
      if (asked) contents.reload()
      else failed('This artifact tried to go to another page by itself. Choose Refresh to open it again.')
    })
    contents.on('did-frame-navigate', (_event, url, status, _text, isMainFrame) => {
      if (!isMainFrame && url.startsWith(base) && status >= 400) failed(status === 401 ? 'This page has expired. Choose Refresh to open it again.' : `The server returned an error (${status}).`)
    })
    contents.on('did-frame-finish-load', (_event, isMainFrame, processId, routingId) => {
      const frame = contents.mainFrame.frames[0]
      if (!isMainFrame && frame?.routingId === routingId && frame.processId === processId) frame.executeJavaScript(PRINT_LIGHT).catch(() => {})
    })
    contents.on('render-process-gone', () => failed('This artifact stopped working. Choose Refresh to start it again.'))
  }

  /** Only what someone clicked or typed opens a link, and only one, and they get to see its address first. */
  private link(shown: Shown, url: string): void {
    if (shown !== this.shown || !/^(https?|mailto):/i.test(url) || !this.handsOn(shown)) return
    shown.touched = 0
    this.news({ key: shown.key, type: 'link', url })
  }

  private handsOn = ({ touched }: Shown): boolean => Date.now() - touched < HANDS_ON

  private frame(key: string): Electron.WebFrameMain {
    const frame = this.shown?.key === key ? this.shown.view.webContents.mainFrame.frames[0] : undefined
    if (!frame) throw new Error("The artifact isn't open.")
    return frame
  }
}

const mayReach = (site?: Site): boolean => site?.choice === 'allowed' && !site.never

/** The sites that Chromium lets a page connect to, and its own files, or it couldn't go from one page to the next. */
function allowlist({ sites }: Shown): string {
  const allowed = [...sites.values()].filter(mayReach).flatMap(({ name }) => [`"https://${name}"`, `"wss://${name}"`])
  // Where a site redirects to is up to `mayRequest`, as for any other request.
  return `(${[`"${FILES}"`, ...allowed].join(' ')})${allowed.length ? ';redirects=allow' : ''}`
}
