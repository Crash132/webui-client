import { WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { isArtifactId, type ArtifactTool } from '../shared/artifacts'
import type { ArtifactNews, ArtifactPage, Look, Place } from '../shared/types'
import { HttpError, type Client } from './client'

/** Only this app's own page for holding an artifact has an address like this, and only in the artifact's session. */
const HOST = 'yavlo-artifact://host/'
const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups'
/** How long after a click or a key press a page may open a link or save a file. */
const HANDS_ON = 5000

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

const attribute = (text: string): string => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

interface Shown {
  key: string
  view: WebContentsView
  /** The address that all of the artifact's own files start with. It works as the sign-in to them, and to nothing else. */
  base: string
  /** It has tools, so its page may learn things that mustn't leave: it reaches its own files and nothing else. */
  closed: boolean
  /** When the person last clicked or typed in it, unless that has been used up. */
  touched: number
}

/**
 * Shows one artifact beside the chat, in a view that shares nothing with the app's window. The artifact runs in a
 * sandboxed frame without an origin, in its own process, inside an empty page of ours. Its session has no cookies and
 * no tokens, and no permissions either. It has no way to call this process: its messages go through
 * src/preload/artifact.ts to the window, which decides what to do about them.
 */
export class ArtifactView {
  news: (news: ArtifactNews) => void = () => {}
  openExternal: (url: string) => void = () => {}
  /** For the menu of a right-click; `open` is for the links in it. */
  onContents: (contents: WebContents, open: (url: string) => void) => void = () => {}

  private shown: Shown | null = null
  /** Goes up whenever what is on its way is no longer wanted. */
  private turn = 0
  private look: Look = { theme: 'light', language: 'en', font: '', fontSize: '' }
  private guest: { server: string; ses: Session } | null = null

  constructor(private client: Client, private window: () => BrowserWindow | null) {}

  async open(key: string, id: string, look: Look): Promise<ArtifactPage> {
    this.close()
    const turn = this.turn
    const server = this.client.server?.url
    if (!server || !isArtifactId(id)) throw new HttpError(0, "That isn't an artifact.")
    const { origin } = new URL(server)
    const page = await this.client.request('POST', `/api/v1/artifacts/${id}/view`, { origin }) as
      { path?: string; closed?: boolean; tools?: ArtifactTool[]; state?: Record<string, unknown> }
    const window = this.window()
    if (turn !== this.turn || !window || this.client.server?.url !== server) throw new HttpError(0, 'This artifact was closed.')
    if (!/^\/api\/v1\/artifacts\/view\/[^/?#\\]+\/$/.test(page.path ?? '')) throw new HttpError(0, "The server's answer about this artifact makes no sense.")
    const tools = page.tools ?? []

    const view = new WebContentsView({
      webPreferences: {
        session: this.session(server), preload: join(import.meta.dirname, '../preload/artifact.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false, safeDialogs: true,
        // One that opens during a reply must not take the keyboard from someone who is typing.
        focusOnNavigation: false
      }
    })
    const shown: Shown = {
      key, view, base: server + page.path,
      // The server says which pages are; one that has tools counts in any case.
      closed: page.closed !== false || tools.length > 0, touched: 0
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
    return { tools, state: page.state ?? {} }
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
    const window = this.window()
    if (window && !window.isDestroyed()) {
      if (shown.view.webContents.isFocused()) window.webContents.focus()
      window.contentView.removeChildView(shown.view)
    }
    shown.view.webContents?.close() // Already gone if the whole window is.
  }

  /** The empty page around the artifact. Being the parent of its frame is what makes the artifact take it for the app. */
  private hostPage(): Response {
    const { shown } = this
    if (!shown) return new Response(null, { status: 404 })
    const sandbox = shown.closed ? SANDBOX : `${SANDBOX} allow-downloads`
    return new Response(
      '<!doctype html><style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style>' +
      `<iframe title="Artifact" src="${attribute(`${shown.base}?${new URLSearchParams({ ...this.look })}`)}" ` +
      `sandbox="${sandbox}" referrerpolicy="no-referrer"></iframe>`,
      { headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-src http: https:; base-uri 'none'; form-action 'none'"
      } }
    )
  }

  private session(server: string): Session {
    if (this.guest?.server === server) {
      // Nothing that one artifact left behind is there for the next.
      void this.guest.ses.clearStorageData()
      return this.guest.ses
    }
    const ses = this.client.guestSession(`artifact-${randomUUID()}`)
    ses.protocol.handle(new URL(HOST).protocol.slice(0, -1), () => this.hostPage())
    ses.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !this.mayRequest(url) }))
    ses.webRequest.onHeadersReceived(({ url, responseHeaders = {} }, callback) => callback(this.shown?.closed && url.startsWith(this.shown.base)
      ? { responseHeaders: withPopups(responseHeaders) } : {}))
    ses.on('will-download', (event) => { if (this.shown?.closed !== false || !this.handsOn(this.shown)) event.preventDefault() })
    this.guest = { server, ses }
    return ses
  }

  private mayRequest(url: string): boolean {
    if (/^(blob|data|devtools):/i.test(url) || url === HOST) return true
    return !!this.shown && (url.startsWith(this.shown.base) || (!this.shown.closed && /^(https?|wss?):/i.test(url)))
  }

  private guard(shown: Shown): void {
    const { view, base, closed } = shown
    const contents = view.webContents
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    const touch = (): void => { shown.touched = Date.now() }
    contents.on('before-mouse-event', (_event, { type }) => { if (type === 'mouseDown' || type === 'mouseUp') touch() })
    contents.on('before-input-event', (_event, { type }) => { if (type === 'keyDown') touch() })

    // The artifact stays where it is; its links open in the real browser.
    contents.on('will-frame-navigate', (event) => {
      if (event.url.startsWith(base) && !event.isMainFrame) return
      // A page without tools may have frames of its own, such as a video.
      const inside = !event.isMainFrame && !!event.frame && event.frame.parent !== contents.mainFrame
      if (inside && !closed && /^(https?|about|blob|data):/i.test(event.url)) return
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

  /** Only what someone clicked or typed opens a link, and only one. */
  private link(shown: Shown, url: string): void {
    if (shown !== this.shown || !/^(https?|mailto):/i.test(url) || !this.handsOn(shown)) return
    shown.touched = 0
    // An address can carry off what a tool said, so there the person gets to see it first.
    if (shown.closed) this.news({ key: shown.key, type: 'link', url })
    else this.openExternal(url)
  }

  private handsOn = ({ touched }: Shown): boolean => Date.now() - touched < HANDS_ON

  private frame(key: string): Electron.WebFrameMain {
    const frame = this.shown?.key === key ? this.shown.view.webContents.mainFrame.frames[0] : undefined
    if (!frame) throw new Error("The artifact isn't open.")
    return frame
  }
}

/**
 * The server lets no page with tools open pop-ups. Here a pop-up never opens anyway, but the wish for one has to get
 * out of the sandbox before the person can be asked about it.
 */
function withPopups(headers: Record<string, string[]>): Record<string, string[]> {
  return Object.fromEntries(Object.entries(headers).map(([name, values]) =>
    [name, name.toLowerCase() === 'content-security-policy' ? values.map((value) => value.replace(/(^|;\s*)sandbox(?=[\s;]|$)/i, '$1sandbox allow-popups')) : values]))
}
