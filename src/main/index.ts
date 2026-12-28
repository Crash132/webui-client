import {
  app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, safeStorage, screen, shell, Tray,
  type MenuItemConstructorOptions
} from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AppState, Credentials, Reply, Settings } from '../shared/types'
import { Client, describe, HttpError } from './client'
import { Store } from './store'
import { Updates } from './updates'

// Lets tests and side-by-side setups keep their own settings.
const profile = process.env.WEBUI_CLIENT_PROFILE
if (profile) app.setPath('userData', profile)

const HIDDEN_FLAG = '--hidden'
const resources = app.isPackaged ? process.resourcesPath : join(import.meta.dirname, '../../build')

let window: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let store: Store
let client: Client
let updates: Updates

function titleBarColors(): { color: string; symbolColor: string } {
  return { color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#c9cecd' : '#48504f' }
}

function openExternal(url: string): void {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
}

function show(): void {
  if (!window) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function command(name: 'new-chat' | 'focus-composer' | 'settings'): void {
  show()
  window?.webContents.send('command', name)
}

function createWindow(): void {
  const saved = store.bounds
  const visible = saved?.x !== undefined && saved.y !== undefined && screen.getAllDisplays().some(({ workArea: a }) =>
    saved.x! < a.x + a.width - 80 && saved.x! + saved.width > a.x + 80 && saved.y! >= a.y - 10 && saved.y! < a.y + a.height - 40)
  window = new BrowserWindow({
    width: saved?.width ?? 1180,
    height: saved?.height ?? 800,
    ...(visible ? { x: saved!.x, y: saved!.y } : {}),
    minWidth: 420,
    minHeight: 480,
    show: false,
    title: app.getName(),
    icon: join(resources, 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17191a' : '#fbfcfb',
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...titleBarColors(), height: 44 },
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true
    }
  })
  if (saved?.maximized) window.maximize()

  window.once('ready-to-show', () => { if (!process.argv.includes(HIDDEN_FLAG)) window?.show() })
  window.on('close', (event) => {
    if (!window) return
    store.bounds = { ...window.getNormalBounds(), maximized: window.isMaximized() }
    if (store.settings.closeToTray && !quitting) {
      event.preventDefault()
      window.hide()
    }
  })
  window.on('closed', () => { window = null })

  // The window only ever shows this app; every link opens in the real browser.
  window.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' } })
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window?.webContents.getURL()) { event.preventDefault(); openExternal(url) }
  })
  window.webContents.session.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write')
  })
  window.webContents.on('context-menu', (_event, params) => {
    const items: MenuItemConstructorOptions[] = []
    for (const word of params.dictionarySuggestions) {
      items.push({ label: word, click: () => window?.webContents.replaceMisspelling(word) })
    }
    if (params.misspelledWord) {
      items.push(
        { label: 'Add to dictionary', click: () => window?.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord) },
        { type: 'separator' }
      )
    }
    if (params.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' })
    else if (params.selectionText.trim()) items.push({ role: 'copy' })
    if (/^https?:/.test(params.linkURL)) {
      items.push(
        { label: 'Open link', click: () => openExternal(params.linkURL) },
        { label: 'Copy link', click: () => window?.webContents.executeJavaScript(`navigator.clipboard.writeText(${JSON.stringify(params.linkURL)})`) }
      )
    }
    if (items.length) Menu.buildFromTemplate(items).popup()
  })

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

/** The menu bar is hidden; this is what makes the keyboard shortcuts work. */
function createMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [
        { label: 'New chat', accelerator: 'CmdOrCtrl+N', click: () => command('new-chat') },
        { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => command('settings') },
        { type: 'separator' },
        { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomIn', accelerator: 'CmdOrCtrl+=', visible: false }, { role: 'zoomOut' },
        { type: 'separator' }, { role: 'togglefullscreen' }
      ]
    }
  ]))
}

function applySettings(settings: Settings): string | undefined {
  nativeTheme.themeSource = settings.theme
  updates.setAutomatic(settings.autoUpdate)
  if (app.isPackaged && process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin: settings.openAtLogin, args: settings.closeToTray ? [HIDDEN_FLAG] : [] })
  }
  if (settings.closeToTray && !tray) {
    tray = new Tray(nativeImage.createFromPath(join(resources, 'icon.png')).resize({ width: 16, height: 16, quality: 'best' }))
    tray.setToolTip(app.getName())
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open', click: show },
      { label: 'New chat', click: () => command('new-chat') },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    ]))
    tray.on('click', show)
  } else if (!settings.closeToTray && tray) {
    tray.destroy()
    tray = null
  }
  globalShortcut.unregisterAll()
  if (settings.hotkey) {
    try {
      const registered = globalShortcut.register(settings.hotkey, () => {
        if (window?.isFocused()) window.minimize()
        else command('focus-composer')
      })
      if (!registered) return `Another app is already using ${settings.hotkey}.`
    } catch {
      return `${settings.hotkey} can't be used as a shortcut.`
    }
  }
  return undefined
}

async function reply<T>(run: () => Promise<T>): Promise<Reply<T>> {
  try {
    return { ok: true, data: await run() }
  } catch (e) {
    return { ok: false, status: e instanceof HttpError ? e.status : 0, message: describe(e) }
  }
}

function registerIpc(resumed: Promise<void>): void {
  ipcMain.handle('state', async (): Promise<AppState> => {
    await resumed
    return {
      version: app.getVersion(), platform: process.platform, settings: store.settings, serverUrl: store.serverUrl,
      server: client.server, user: client.user, problem: client.problem, updates: updates.status,
      liveId: client.live.id
    }
  })
  ipcMain.handle('connect', (_e, url: string) => client.connect(url))
  ipcMain.handle('trust-certificate', (_e, host: string, fingerprint: string) => client.trustCertificate(host, fingerprint))
  ipcMain.handle('sign-in', (_e, credentials: Credentials) => client.signIn(credentials))
  ipcMain.handle('verify-code', (_e, code: string, recovery: boolean) => client.verifyCode(code, recovery))
  ipcMain.handle('browser-sign-in', async () => {
    const result = await client.browserSignIn()
    show()
    return result
  })
  ipcMain.handle('cancel-browser-sign-in', () => client.cancelBrowserSignIn())
  ipcMain.handle('sign-out', () => client.signOut())
  ipcMain.handle('request', (_e, method: string, path: string, body?: unknown) => reply(() => client.request(method, path, body)))
  ipcMain.handle('upload', (_e, name: string, type: string, bytes: ArrayBuffer) => reply(() => client.upload(name, type, bytes)))
  ipcMain.handle('data-url', (_e, path: string) => reply(() => client.dataUrl(path)))
  ipcMain.on('chat-start', (event, id: string, body: unknown) => {
    const emit = (message: object): void => { if (!event.sender.isDestroyed()) event.sender.send('chat', { id, ...message }) }
    client.chat(id, body, (events) => emit({ type: 'data', events }))
      .then(() => emit({ type: 'done' }), (e) => emit({ type: 'error', message: describe(e) }))
  })
  ipcMain.on('chat-stop', (_e, id: string) => client.stopChat(id))
  ipcMain.on('live-answer', (_e, ack: number, value: unknown) => client.live.answer(ack, value))
  ipcMain.handle('set-settings', (_e, patch: Partial<Settings>) => {
    const settings = store.patchSettings(patch)
    const error = applySettings(settings)
    if (error) return { settings: store.patchSettings({ hotkey: '' }), error }
    return { settings }
  })
  ipcMain.handle('save-text', async (_e, name: string, text: string) => {
    if (!window) return false
    const result = await dialog.showSaveDialog(window, {
      defaultPath: name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim(),
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    })
    if (result.canceled || !result.filePath) return false
    await writeFile(result.filePath, text, 'utf8')
    return true
  })
  ipcMain.handle('check-for-updates', () => updates.check())
  ipcMain.on('install-update', () => updates.install())
  ipcMain.on('open-external', (_e, url: string) => openExternal(url))
  ipcMain.on('notify', (_e, title: string, body: string) => {
    if (window?.isFocused() || !Notification.isSupported()) return
    const notification = new Notification({ title, body, icon: join(resources, 'icon.png') })
    notification.on('click', show)
    notification.show()
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.setAppUserModelId('com.webuiclient.app')
  app.on('second-instance', show)
  app.on('before-quit', () => { quitting = true })
  app.on('will-quit', () => globalShortcut.unregisterAll())
  app.on('window-all-closed', () => app.quit())
  nativeTheme.on('updated', () => { if (process.platform !== 'darwin') window?.setTitleBarOverlay({ ...titleBarColors(), height: 44 }) })
  void app.whenReady().then(() => {
    // Windows always has encryption; a bare Linux test machine doesn't.
    if (profile && process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true)
    store = new Store()
    client = new Client(store)
    client.onSignedOut = (message) => window?.webContents.send('signed-out', message)
    client.live.emit = (news) => window?.webContents.send('live', news)
    updates = new Updates()
    updates.onChange = (status) => window?.webContents.send('updates', status)
    applySettings(store.settings)
    createMenu()
    registerIpc(client.resume())
    createWindow()
  })
}
