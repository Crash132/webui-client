import { BrowserWindow, screen, type Rectangle, type WebContents } from 'electron'
import { join } from 'node:path'
import { isMac } from './build'

const WIDTH = 640
/** As tall as it gets by itself once there is a chat in it. */
const TALL = 560
/** After this long out of sight, it starts over with an empty chat. */
const STALE = 10 * 60_000

/** Moves and shrinks a window as little as it takes to have all of it on the screen. */
export function fit({ x, y, width, height }: Rectangle, area: Rectangle): Rectangle {
  width = Math.min(width, area.width)
  height = Math.min(height, area.height)
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
    width, height
  }
}

/** Where it opens: in the middle, a little above the centre, with room to grow downwards. */
export const startIn = (area: Rectangle, width: number, height: number): Rectangle =>
  fit({ x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + area.height * 0.2), width, height }, area)

/**
 * The small window for a quick question. It stays on top of other apps and out of the taskbar until it is put away,
 * and goes on with its chat when it comes back soon. Its page says how tall it has to be; see Quick.tsx.
 */
export class QuickWindow {
  window: BrowserWindow | null = null
  /** Its page runs, and hears what it is sent. */
  ready = false
  onContentsGone: (contents: WebContents) => void = () => {}

  private hiddenAt = 0
  private wanted = false
  /** There is a chat in it, so its height is up to the person. */
  private open = false
  private tall = TALL

  /** `prepare` sets up the window like any other of the app's, and loads the page into it. */
  constructor(private prepare: (window: BrowserWindow) => void) {}

  /** For the shortcut: shows it, or puts it away if it is in use. */
  toggle(): void {
    if (this.window?.isVisible() && this.window.isFocused()) this.hide()
    else this.show()
  }

  /** With `same`, it has the chat that was in it, however long ago that was. */
  show(same = false): void {
    this.wanted = true
    if (!this.window) return this.create() // Shown once its page has said how tall it is.
    if (!this.ready) return
    const { window } = this
    if (!window.isVisible()) {
      window.webContents.send('command', !same && Date.now() - this.hiddenAt > STALE ? 'start-over' : 'focus-composer')
      const here = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      const bounds = window.getBounds()
      // It stays where it was put, unless the person is now on another screen.
      if (screen.getDisplayMatching(bounds).id !== here.id) window.setBounds(startIn(here.workArea, bounds.width, bounds.height))
    }
    window.show()
    window.focus()
  }

  hide(): void {
    this.wanted = false
    if (!this.window?.isVisible()) return
    this.hiddenAt = Date.now()
    this.window.hide()
  }

  /** From its page: how tall it has to be, in its own pixels, or null if there is a chat in it. */
  size(height: number | null): void {
    const { window } = this
    if (!window) return
    const first = !this.ready
    this.ready = true
    this.open = height === null
    const bounds = window.getBounds()
    const to = height === null ? this.tall : Math.ceil(height * window.webContents.getZoomFactor())
    if (to !== bounds.height) window.setBounds(fit({ ...bounds, height: to }, screen.getDisplayMatching(bounds).workArea))
    if (first && this.wanted) this.show()
  }

  /** For when the person signs out, or the app is done. Nothing in it is kept. */
  close(): void {
    this.window?.destroy()
  }

  private create(): void {
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const window = new BrowserWindow({
      ...startIn(workArea, WIDTH, 160),
      minWidth: 420,
      show: false,
      frame: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // On a Mac only a panel can be over an app in full screen, and take the keyboard without bringing Yavlo to the front.
      ...(isMac ? { type: 'panel' } : {}),
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/index.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true
      }
    })
    this.window = window
    this.ready = this.open = false
    if (isMac) window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    window.on('will-resize', (_event, bounds) => { if (this.open) this.tall = bounds.height })
    window.on('close', (event) => {
      event.preventDefault()
      this.hide()
    })
    const { webContents: contents } = window
    window.on('closed', () => {
      this.window = null
      this.ready = false
      this.onContentsGone(contents)
    })
    // The next time there is a new one.
    contents.on('render-process-gone', () => this.close())
    this.prepare(window)
  }
}
