import {
  app, autoUpdater as squirrel, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, protocol, safeStorage, screen, shell, Tray,
  type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type WebContents
} from 'electron'
import { accessSync, constants } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { APP_NAME, DOWNLOAD_PAGE, type AppState, type Command, type Credentials, type Look, type Place, type Reply, type Settings } from '../shared/types'
import type { Site } from '../shared/artifacts'
import { imageFile } from '../shared/images'
import { ArtifactView, SCHEME } from './artifact'
import { isMac } from './build'
import { Client, describe, HttpError } from './client'
import { finishRename, repairTaskbar } from './rename'
import { Store } from './store'
import { Updates } from './updates'

// Lets tests and side-by-side setups keep their own settings.
const profile = process.env.WEBUI_CLIENT_PROFILE
if (profile) app.setPath('userData', profile)
// Its pages work like any others. What answers to such an address exists only in an artifact's session.
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])

const HIDDEN_FLAG = '--hidden'
/** The height of the strip at the top of the window that holds the window buttons. */
const TITLE_BAR = 44
const resources = app.isPackaged ? process.resourcesPath : join(import.meta.dirname, '../../build')

let window: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let store: Store
let client: Client
let artifact: ArtifactView
let updates: Updates
/** The picture that was right-clicked last. The menu's own event leaves out the address of a large one. */
let pointedAt = { address: '', name: '' }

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
  if (isMac) app.focus({ steal: true }) // Otherwise a hidden app stays behind the one in use.
}

/** Puts the window away while the app keeps running. */
function hide(): void {
  // A full-screen window has its own space on a Mac, which would be left behind empty.
  if (isMac && window?.isFullScreen()) {
    window.once('leave-full-screen', () => window?.hide())
    window.setFullScreen(false)
  } else {
    window?.hide()
  }
}

function command(name: Command): void {
  show()
  window?.webContents.send('command', name)
}

function createWindow(hidden = false): void {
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
    title: APP_NAME,
    icon: join(resources, 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17191a' : '#fbfcfb',
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...(isMac ? {} : titleBarColors()), height: TITLE_BAR },
    ...(isMac ? { trafficLightPosition: { x: 16, y: 15 } } : {}),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true
    }
  })
  if (saved?.maximized) window.maximize()

  window.once('ready-to-show', () => { if (!hidden) window?.show() })
  window.on('close', (event) => {
    if (!window) return
    store.bounds = { ...window.getNormalBounds(), maximized: window.isMaximized() }
    if ((isMac || store.settings.closeToTray) && !quitting) {
      event.preventDefault()
      hide()
    }
  })
  window.on('closed', () => {
    window = null
    artifact.close()
  })
  // A window that starts over doesn't know about the artifact that is still on top of it.
  window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument) artifact.close() })

  // The window only ever shows this app; every link opens in the real browser.
  window.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' } })
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window?.webContents.getURL()) { event.preventDefault(); openExternal(url) }
  })
  window.webContents.session.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write')
  })
  addContextMenu(window.webContents)

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

function addContextMenu(contents: WebContents, open = openExternal): void {
  contents.on('context-menu', (_event, params) => {
    const items: MenuItemConstructorOptions[] = []
    for (const word of params.dictionarySuggestions) {
      items.push({ label: word, click: () => contents.replaceMisspelling(word) })
    }
    if (params.misspelledWord) {
      items.push(
        { label: 'Add to dictionary', click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) },
        { type: 'separator' }
      )
    }
    if (params.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' })
    else if (params.selectionText.trim()) items.push({ role: 'copy' })
    // Only for the app's own pictures. What an artifact may save is up to its session.
    if (params.mediaType === 'image' && contents === window?.webContents) {
      items.push(
        { label: 'Save image as…', click: () => void saveImage() },
        { label: 'Copy image', click: () => contents.copyImageAt(params.x, params.y) }
      )
    }
    if (/^https?:/.test(params.linkURL)) {
      items.push(
        { label: 'Open link', click: () => open(params.linkURL) },
        { label: 'Copy link', click: () => clipboard.writeText(params.linkURL) }
      )
    }
    if (items.length) Menu.buildFromTemplate(items).popup()
  })
}

function createMacMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: APP_NAME,
      submenu: [
        { role: 'about', label: `About ${APP_NAME}` },
        { label: 'Check for Updates…', click: () => { command('settings'); void updates.check() } },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'Cmd+,', click: () => command('settings') },
        { type: 'separator' }, { role: 'services' }, { type: 'separator' },
        { role: 'hide', label: `Hide ${APP_NAME}` }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' }, { role: 'quit', label: `Quit ${APP_NAME}` }
      ]
    },
    {
      label: 'File',
      submenu: [
        { label: 'New Chat', accelerator: 'Cmd+N', click: () => command('new-chat') },
        { label: 'Search Chats', accelerator: 'Cmd+K', click: () => command('search') },
        { type: 'separator' }, { role: 'close' }
      ]
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Show or Hide Sidebar', accelerator: 'Cmd+B', click: () => command('toggle-sidebar') },
        { type: 'separator' }, ...viewItems
      ]
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: `${APP_NAME} on GitHub`, click: () => openExternal(DOWNLOAD_PAGE.replace('/releases/latest', '')) }] }
  ]))
}

const viewItems: MenuItemConstructorOptions[] = [
  { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
  { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomIn', accelerator: 'CmdOrCtrl+=', visible: false }, { role: 'zoomOut' },
  { type: 'separator' }, { role: 'togglefullscreen' }
]

/** On Windows the menu bar is hidden; this is what makes the keyboard shortcuts work. */
function createMenu(): void {
  if (isMac) return createMacMenu()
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
    { label: 'View', submenu: viewItems }
  ]))
}

/** The Mac menu bar takes a black and transparent picture and colours it to match the others. */
function trayIcon(): Electron.NativeImage {
  if (isMac) return nativeImage.createFromPath(join(resources, 'menubarTemplate.png'))
  return nativeImage.createFromPath(join(resources, 'icon.png')).resize({ width: 16, height: 16, quality: 'best' })
}

/** Returns what to tell the user who `asked` for it, if macOS won't do it. */
function setMacLoginItem(on: boolean, asked = false): string | undefined {
  if (!isMac || !app.isPackaged) return undefined
  const { status } = app.getLoginItemSettings()
  // It can also be switched off in System Settings, and only the user may undo that.
  if (on ? ['not-registered', 'not-found'].includes(status) : ['enabled', 'requires-approval'].includes(status)) {
    app.setLoginItemSettings({ openAtLogin: on })
  }
  if (on && asked && app.getLoginItemSettings().status !== 'enabled') {
    return `To finish, turn on ${APP_NAME} in System Settings → General → Login Items.`
  }
  return undefined
}

/** In the disk image or the Downloads folder macOS keeps the app read-only, so it couldn't be updated. */
function movedToApplications(): boolean {
  if (!isMac || !app.isPackaged || profile || app.isInApplicationsFolder()) return false
  try {
    accessSync(join(process.execPath, '../../../..'), constants.W_OK)
    return false
  } catch { /* read-only */ }
  const answer = dialog.showMessageBoxSync({
    message: `Move ${APP_NAME} to the Applications folder?`,
    detail: "It can't update itself from where it is now.",
    buttons: ['Move to Applications', 'Not Now'], defaultId: 0, cancelId: 1
  })
  try {
    return answer === 0 && app.moveToApplicationsFolder()
  } catch (e) {
    dialog.showErrorBox(`${APP_NAME} couldn't be moved`, `Drag it to the Applications folder in Finder instead.\n\n${describe(e)}`)
    return false
  }
}

function applySettings(settings: Settings): string | undefined {
  nativeTheme.themeSource = settings.theme
  updates.setAutomatic(settings.autoUpdate)
  if (app.isPackaged && process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin: settings.openAtLogin, args: settings.closeToTray ? [HIDDEN_FLAG] : [] })
  }
  if (settings.closeToTray && !tray) {
    tray = new Tray(trayIcon())
    tray.setToolTip(APP_NAME)
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open', click: show },
      { label: 'New chat', click: () => command('new-chat') },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    ]))
    if (!isMac) tray.on('click', show) // On a Mac a click opens the menu.
  } else if (!settings.closeToTray && tray) {
    tray.destroy()
    tray = null
  }
  globalShortcut.unregisterAll()
  if (settings.hotkey) {
    try {
      const registered = globalShortcut.register(settings.hotkey, () => {
        if (window?.isFocused()) isMac ? app.hide() : window.minimize()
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

/** Only the app's own page may ask for things here. An artifact runs in the same window, but in a page apart. */
const ipc = {
  handle: (channel: string, run: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!isOurs(event)) throw new Error('Refused.')
      return run(event, ...args)
    }),
  on: (channel: string, run: (event: IpcMainEvent, ...args: any[]) => void): void =>
    void ipcMain.on(channel, (event, ...args) => { if (isOurs(event)) run(event, ...args) })
}
const isOurs = (event: IpcMainEvent | IpcMainInvokeEvent): boolean =>
  !!window && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame

async function saveFile(name: string, kind: { name: string; extensions: string[] }, content: string | Uint8Array): Promise<boolean> {
  if (!window) return false
  const result = await dialog.showSaveDialog(window, { defaultPath: name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim(), filters: [kind] })
  if (result.canceled || !result.filePath) return false
  await writeFile(result.filePath, content)
  return true
}

async function saveImage(): Promise<void> {
  const file = imageFile(pointedAt.address, pointedAt.name)
  try {
    if (!file) throw new Error('This image has no contents to save.')
    await saveFile(file.name, { name: 'Image', extensions: [file.extension] }, file.bytes)
  } catch (e) {
    dialog.showErrorBox("Couldn't save the image", e instanceof Error ? e.message : String(e))
  }
}

function registerIpc(resumed: Promise<void>): void {
  ipc.handle('state', async (): Promise<AppState> => {
    await resumed
    return {
      version: app.getVersion(), platform: process.platform, settings: store.settings, serverUrl: store.serverUrl,
      server: client.server, user: client.user, problem: client.problem, updates: updates.status,
      liveId: client.live.id
    }
  })
  ipc.handle('connect', (_e, url: string) => client.connect(url))
  ipc.handle('trust-certificate', (_e, host: string, fingerprint: string) => client.trustCertificate(host, fingerprint))
  ipc.handle('sign-in', (_e, credentials: Credentials) => client.signIn(credentials))
  ipc.handle('verify-code', (_e, code: string, recovery: boolean) => client.verifyCode(code, recovery))
  ipc.handle('browser-sign-in', async () => {
    const result = await client.browserSignIn()
    show()
    return result
  })
  ipc.handle('cancel-browser-sign-in', () => client.cancelBrowserSignIn())
  ipc.handle('sign-out', () => {
    artifact.close()
    return client.signOut()
  })
  ipc.handle('request', (_e, method: string, path: string, body?: unknown) => reply(() => client.request(method, path, body)))
  ipc.handle('upload', (_e, name: string, type: string, bytes: ArrayBuffer, read: boolean) => reply(() => client.upload(name, type, bytes, read)))
  ipc.handle('data-url', (_e, path: string) => reply(() => client.dataUrl(path)))
  ipc.on('chat-start', (event, id: string, body: unknown) => {
    const emit = (message: object): void => { if (!event.sender.isDestroyed()) event.sender.send('chat', { id, ...message }) }
    client.chat(id, body, (events) => emit({ type: 'data', events }))
      .then(() => emit({ type: 'done' }), (e) => emit({ type: 'error', message: describe(e) }))
  })
  ipc.on('chat-stop', (_e, id: string) => client.stopChat(id))
  ipc.on('live-answer', (_e, ack: number, value: unknown) => client.live.answer(ack, value))
  ipc.handle('set-settings', (_e, patch: Partial<Settings>) => {
    const settings = store.patchSettings(patch)
    const loginError = setMacLoginItem(settings.openAtLogin, patch.openAtLogin)
    const error = applySettings(settings)
    if (error) return { settings: store.patchSettings({ hotkey: '' }), error }
    return { settings, error: loginError }
  })
  ipc.handle('save-text', (_e, name: string, text: string) => saveFile(name, { name: 'Markdown', extensions: ['md'] }, text))
  ipc.handle('artifact-open', (_e, key: string, id: string, look: Look) => reply(() => artifact.open(key, id, look)))
  ipc.on('artifact-place', (_e, place: Place | null) => artifact.place(place))
  ipc.handle('artifact-picture', () => artifact.picture().catch(() => null))
  ipc.on('artifact-tell', (_e, key: string, page: number, message: { type: string }) => artifact.tell(key, page, message))
  ipc.handle('artifact-sites', (_e, key: string, sites: string[], choice: Site['choice']) => artifact.choose(key, sites, choice))
  ipc.handle('artifact-print', (_e, key: string) => reply(() => artifact.print(key)))
  ipc.handle('artifact-save', (_e, key: string, title: string) => reply(async () =>
    saveFile(`${title.slice(0, 100)}.pdf`, { name: 'PDF', extensions: ['pdf'] }, await artifact.pdf(key))))
  ipc.on('artifact-close', () => artifact.close())
  // These two come from the page around an artifact, and `hear` makes sure of that.
  ipcMain.on('artifact-connect', (event, page: number, path: string) => artifact.hear(event.senderFrame, { type: 'connect', page, path }))
  ipcMain.on('artifact-message', (event, page: number, data: unknown) => artifact.hear(event.senderFrame, { type: 'message', page, data }))
  ipc.handle('check-for-updates', () => updates.check())
  ipc.on('install-update', () => updates.install())
  ipc.on('point-at-image', (_e, address: string, name: string) => { pointedAt = { address, name } })
  ipc.on('open-external', (_e, url: string) => openExternal(url))
  ipc.on('notify', (_e, title: string, body: string) => {
    if (window?.isFocused() || !Notification.isSupported()) return
    // A Mac already shows the app's own icon, and would put this one next to it.
    const notification = new Notification({ title, body, ...(isMac ? {} : { icon: join(resources, 'icon.png') }) })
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
  if (isMac) {
    // Installing an update closes the windows before the app says that it is quitting.
    squirrel.on('before-quit-for-update', () => { quitting = true })
    // A click on the Dock icon, or opening the app again while it runs.
    app.on('activate', () => {
      if (window) return show()
      if (!store) return // Still starting.
      quitting = false
      createWindow()
    })
  }
  app.on('will-quit', () => globalShortcut.unregisterAll())
  // On a Mac that only happens while quitting or installing an update, which carry on by themselves.
  app.on('window-all-closed', () => { if (!isMac) app.quit() })
  nativeTheme.on('updated', () => { if (!isMac) window?.setTitleBarOverlay({ ...titleBarColors(), height: TITLE_BAR }) })
  void app.whenReady().then(async () => {
    if (movedToApplications()) return // It opens again from there.
    if (!profile && await finishRename(HIDDEN_FLAG)) return // It opens again under its new name.
    // Windows always has encryption; a bare Linux test machine doesn't.
    if (profile && process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true)
    store = new Store()
    client = new Client(store)
    client.onSignedOut = (message) => {
      artifact.close()
      window?.webContents.send('signed-out', message)
    }
    artifact = new ArtifactView(client, store, () => window)
    artifact.onContents = addContextMenu
    artifact.news = (news) => window?.webContents.send('artifact', news)
    client.live.emit = (news) => window?.webContents.send('live', news)
    updates = new Updates()
    updates.onChange = (status) => window?.webContents.send('updates', status)
    applySettings(store.settings)
    setMacLoginItem(store.settings.openAtLogin)
    createMenu()
    registerIpc(client.resume())
    createWindow(process.argv.includes(HIDDEN_FLAG) || (isMac && app.getLoginItemSettings().wasOpenedAtLogin))
    if (!profile) repairTaskbar()
  })
}
