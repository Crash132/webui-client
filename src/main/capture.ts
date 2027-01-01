import { BrowserWindow, desktopCapturer, screen, systemPreferences, type Display, type NativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { pixelsOf, type Area } from '../shared/capture'
import { APP_NAME } from '../shared/types'
import { isMac } from './build'

/** How long the system takes to fade out a window. */
const FADE = 300

let busy = false
export const isCapturing = (): boolean => busy

/**
 * Lets the person choose a part of a screen, and returns a picture of it (PNG), or null if they changed their mind.
 * `ours` are the app's windows, which get out of the way; `asking` is the one to come back to.
 */
export async function captureScreen(ours: BrowserWindow[], asking: BrowserWindow): Promise<Buffer | null> {
  if (busy) return null
  busy = true
  try {
    if (isMac) await mustBeAllowed()
    // One in full screen has a space of its own on a Mac, and isn't over anything.
    const away = ours.filter((window) => window.isVisible() && !window.isMinimized() && !(isMac && window.isFullScreen()))
    for (const window of away) window.hide()
    try {
      await wait(FADE)
      return isMac ? await choosePartOnMac() : await choosePart()
    } finally {
      for (const window of away) if (window !== asking && !window.isDestroyed()) window.showInactive()
      if (!asking.isDestroyed()) {
        asking.show()
        asking.focus()
      }
    }
  } finally {
    busy = false
  }
}

/** Without permission, a Mac would take a picture of an empty desktop. */
async function mustBeAllowed(): Promise<void> {
  if (systemPreferences.getMediaAccessStatus('screen') === 'granted') return
  // Trying is what makes macOS ask, and puts the app on the list in its settings.
  await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {})
  throw new Error(`Allow ${APP_NAME} in System Settings → Privacy & Security → Screen & System Audio Recording, then quit ${APP_NAME} and open it again.`)
}

/** The Mac's own way to choose, which can also take a single window. */
async function choosePartOnMac(): Promise<Buffer | null> {
  const file = join(tmpdir(), `yavlo-${randomUUID()}.png`)
  try {
    // There is no file if the person pressed Escape, and some versions of macOS call that an error.
    await promisify(execFile)('/usr/sbin/screencapture', ['-i', '-x', '-o', file]).catch(() => {})
    return await readFile(file).catch(() => null)
  } finally {
    await rm(file, { force: true })
  }
}

/** Everywhere else: every screen gets a still picture of itself on top, on which the person draws a box. */
async function choosePart(): Promise<Buffer | null> {
  const shots: { display: Display; picture: NativeImage }[] = []
  for (const display of screen.getAllDisplays()) shots.push({ display, picture: await pictureOf(display) })
  const overlays: BrowserWindow[] = []
  try {
    return await new Promise((resolve, reject) => {
      const cursor = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id
      for (const { display, picture } of shots) {
        overlays.push(overlay(display, picture, display.id === cursor, (area) =>
          resolve(area && picture.crop(pixelsOf(area, picture.getSize())).toPNG()), reject))
      }
    })
  } finally {
    for (const window of overlays) window.destroy()
  }
}

async function pictureOf(display: Display): Promise<NativeImage> {
  const { size, scaleFactor } = display
  const thumbnailSize = { width: Math.round(size.width * scaleFactor), height: Math.round(size.height * scaleFactor) }
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize })
  // Some systems don't say which screen is which.
  const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[screen.getAllDisplays().findIndex((d) => d.id === display.id)]
  if (!source || source.thumbnail.isEmpty()) throw new Error("Couldn't take a picture of the screen.")
  return source.thumbnail
}

function overlay({ bounds }: Display, picture: NativeImage, first: boolean, choose: (area: Area | null) => void, fail: (e: Error) => void): BrowserWindow {
  const window = new BrowserWindow({
    ...bounds,
    show: false, frame: false, thickFrame: false, roundedCorners: false, hasShadow: false, resizable: false, movable: false, minimizable: false,
    maximizable: false, skipTaskbar: true, enableLargerThanScreen: true, backgroundColor: '#000000',
    webPreferences: { preload: join(import.meta.dirname, '../preload/capture.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  window.setAlwaysOnTop(true, 'screen-saver') // Over the taskbar too.
  const { webContents: contents } = window
  contents.ipc.handle('capture-shot', () => picture.toJPEG(92))
  contents.ipc.on('capture-ready', () => {
    window.setBounds(bounds) // Made on a screen with another scale, it can have the wrong size.
    window.show()
    if (first) window.focus()
  })
  contents.ipc.on('capture-choose', (_event, area: Area | null) => choose(area))
  window.on('closed', () => choose(null))
  contents.on('render-process-gone', () => fail(new Error("Couldn't show the screen to choose from.")))
  contents.on('did-fail-load', () => fail(new Error("Couldn't show the screen to choose from.")))
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/capture.html`)
  else void window.loadFile(join(import.meta.dirname, '../renderer/capture.html'))
  return window
}
