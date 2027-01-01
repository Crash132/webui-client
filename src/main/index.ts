import {
  app, autoUpdater as squirrel, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, protocol, safeStorage, screen, shell, Tray,
  type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions, type WebContents
} from 'electron'
import { accessSync, constants } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { APP_NAME, DOWNLOAD_PAGE, type AppState, type Command, type Credentials, type HandOver, type Live, type Look, type Place, type Reply, type Settings } from '../shared/types'
import type { Site } from '../shared/artifacts'
import { imageFile } from '../shared/images'
import { ArtifactView, SCHEME } from './artifact'
import { isMac } from './build'
import { captureScreen, isCapturing } from './capture'
import { Client, describe, HttpError } from './client'
import { Questions } from './questions'
import { QuickWindow } from './quick'
import { finishRename, repairTaskbar } from './rename'
import { Store } from './store'
import { Updates } from './updates'

// Lets tests and side-by-side setups keep their own settings.
const profile = process.env.WEBUI_CLIENT_PROFILE
if (profile) app.setPath('userData', profile)
// Its pages work like any others. What answers to such an address exists only in an artifact's session.
protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }])

const HIDDEN_FLAG = '--hidden'
/** Starting the app once more with this opens the window for a quick question, for other apps that run commands. */
const QUICK_FLAG = '--quick-ask'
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

const quick = new QuickWindow((window) => setUp(window, 'quick'))
const questions = new Questions<WebContents>((ack) => client.live.answer(ack, { error: 'This app does not support that.' }))
quick.onContentsGone = (contents) => questions.gone(contents)

/** The windows that show chats. */
const windows = (): BrowserWindow[] => [window, quick.window].filter((w) => w !== null)
const tellAll = (channel: string, value: unknown, except?: WebContents): void => {
  for (const { webContents } of windows()) if (webContents !== except) webContents.send(channel, value)
}

function tellLive(news: Live): void {
  tellAll('live', news)
  for (const { ack } of news.events ?? []) {
    if (ack !== undefined) questions.ask(ack, windows().filter((w) => w !== quick.window || quick.ready).map((w) => w.webContents))
  }
}

/** Opens the window for a quick question, or the whole app if someone has to sign in first. */
function quickAsk(how: 'show' | 'toggle' = 'show'): void {
  if (isCapturing()) return
  if (client?.user) quick[how]()
  else show()
}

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
  // These two are about the window that someone is in.
  if (quick.window?.isFocused() && (name === 'new-chat' || name === 'find')) return quick.window.webContents.send('command', name)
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
    quick.close() // Or the app would go on without a window that anyone can see.
  })
  // A window that starts over doesn't know about the artifact that is still on top of it.
  window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument) artifact.close() })

  setUp(window)
}

/** What every window with chats has in common. `view` is which one it is; see main.tsx. */
function setUp(window: BrowserWindow, view = ''): void {
  const { webContents: contents } = window
  // The window only ever shows this app; every link opens in the real browser.
  contents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' } })
  contents.on('will-navigate', (event, url) => {
    if (url !== contents.getURL()) { event.preventDefault(); openExternal(url) }
  })
  contents.session.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write')
  })
  addContextMenu(contents)

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}#${view}`)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'), { hash: view })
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
    if (params.mediaType === 'image' && windows().some((w) => w.webContents === contents)) {
      items.push(
        { label: 'Save image as…', click: () => void saveImage(BrowserWindow.fromWebContents(contents)) },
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
        { label: 'Quick Ask', click: () => quickAsk() },
        { type: 'separator' },
        { label: 'Search Chats', accelerator: 'Cmd+K', click: () => command('search') },
        { label: 'Find in Chat', accelerator: 'Cmd+F', click: () => command('find') },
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

type Shortcut = 'hotkey' | 'quickHotkey'

/** Returns what to tell the user about the shortcuts that don't work. */
function applySettings(settings: Settings): Partial<Record<Shortcut, string>> {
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
      { label: 'Quick ask', click: () => quickAsk() },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    ]))
    if (!isMac) tray.on('click', show) // On a Mac a click opens the menu.
  } else if (!settings.closeToTray && tray) {
    tray.destroy()
    tray = null
  }
  globalShortcut.unregisterAll()
  return {
    hotkey: register(settings.hotkey, () => {
      if (window?.isFocused()) isMac ? app.hide() : window.minimize()
      else command('focus-composer')
    }),
    quickHotkey: register(settings.quickHotkey, () => quickAsk('toggle'))
  }
}

function register(keys: string, run: () => void): string | undefined {
  if (!keys) return undefined
  try {
    if (globalShortcut.isRegistered(keys)) return `${keys} is already the other shortcut.`
    return globalShortcut.register(keys, run) ? undefined : `Another app is already using ${keys}.`
  } catch {
    return `${keys} can't be used as a shortcut.`
  }
}

async function reply<T>(run: () => Promise<T>): Promise<Reply<T>> {
  try {
    return { ok: true, data: await run() }
  } catch (e) {
    return { ok: false, status: e instanceof HttpError ? e.status : 0, message: describe(e) }
  }
}

/** Only the app's own pages may ask for things here. An artifact runs in the same window, but in a page apart. */
const from = (ours: () => (BrowserWindow | null)[]) => {
  const isOurs = ({ sender, senderFrame }: IpcMainEvent | IpcMainInvokeEvent): boolean =>
    ours().some((w) => w && sender === w.webContents && senderFrame === w.webContents.mainFrame)
  return {
    handle: (channel: string, run: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void =>
      ipcMain.handle(channel, (event, ...args) => {
        if (!isOurs(event)) throw new Error('Refused.')
        return run(event, ...args)
      }),
    on: (channel: string, run: (event: IpcMainEvent, ...args: any[]) => void): void =>
      void ipcMain.on(channel, (event, ...args) => { if (isOurs(event)) run(event, ...args) })
  }
}
/** What only the main window may do, such as signing in or showing artifacts. */
const ipc = from(() => [window])
const quickIpc = from(() => [quick.window])
const anyIpc = from(windows)

async function saveFile(parent: BrowserWindow | null, name: string, kind: { name: string; extensions: string[] }, content: string | Uint8Array): Promise<boolean> {
  if (!parent) return false
  const result = await dialog.showSaveDialog(parent, { defaultPath: name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim(), filters: [kind] })
  if (result.canceled || !result.filePath) return false
  await writeFile(result.filePath, content)
  return true
}

async function saveImage(parent: BrowserWindow | null): Promise<void> {
  const file = imageFile(pointedAt.address, pointedAt.name)
  try {
    if (!file) throw new Error('This image has no contents to save.')
    await saveFile(parent, file.name, { name: 'Image', extensions: [file.extension] }, file.bytes)
  } catch (e) {
    dialog.showErrorBox("Couldn't save the image", e instanceof Error ? e.message : String(e))
  }
}

function registerIpc(resumed: Promise<void>): void {
  anyIpc.handle('state', async (): Promise<AppState> => {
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
    quick.close()
    return client.signOut()
  })
  anyIpc.handle('request', (_e, method: string, path: string, body?: unknown) => reply(() => client.request(method, path, body)))
  anyIpc.handle('upload', (_e, name: string, type: string, bytes: ArrayBuffer, read: boolean) => reply(() => client.upload(name, type, bytes, read)))
  anyIpc.handle('data-url', (_e, path: string) => reply(() => client.dataUrl(path)))
  anyIpc.on('chat-start', (event, id: string, body: unknown) => {
    const emit = (message: object): void => { if (!event.sender.isDestroyed()) event.sender.send('chat', { id, ...message }) }
    client.chat(id, body, (events) => emit({ type: 'data', events }))
      .then(() => emit({ type: 'done' }), (e) => emit({ type: 'error', message: describe(e) }))
  })
  anyIpc.on('chat-stop', (_e, id: string) => client.stopChat(id))
  anyIpc.on('live-answer', (event, ack: number, value: unknown) => {
    if (!questions.answer(ack)) return
    client.live.answer(ack, value)
    tellAll('live', { answered: ack } satisfies Live, event.sender)
  })
  anyIpc.on('live-decline', (event, ack: number) => questions.decline(ack, event.sender))
  anyIpc.handle('set-settings', (event, patch: Partial<Settings>) => {
    let settings = store.patchSettings(patch)
    const loginError = setMacLoginItem(settings.openAtLogin, patch.openAtLogin)
    const errors = applySettings(settings)
    // Only the one that was just chosen: another app may have the other one only for now.
    const failed = (Object.keys(errors) as Shortcut[]).find((key) => key in patch && errors[key])
    if (failed) settings = store.patchSettings({ [failed]: '' })
    tellAll('settings', settings, event.sender)
    return { settings, error: failed ? errors[failed] : loginError }
  })
  anyIpc.handle('capture-screen', (event) => reply(() => captureScreen(windows(), BrowserWindow.fromWebContents(event.sender)!)))
  quickIpc.on('quick-size', (_e, height: number | null) => quick.size(height))
  quickIpc.on('quick-hide', () => quick.hide())
  quickIpc.on('quick-hand-over', (_e, chat: HandOver) => {
    if (!chat.waiting) {
      quick.hide()
      show()
    }
    window?.webContents.send('hand-over', chat)
  })
  ipc.handle('save-text', (_e, name: string, text: string) => saveFile(window, name, { name: 'Markdown', extensions: ['md'] }, text))
  ipc.handle('artifact-open', (_e, key: string, id: string, look: Look) => reply(() => artifact.open(key, id, look)))
  ipc.on('artifact-place', (_e, place: Place | null) => artifact.place(place))
  ipc.handle('artifact-picture', () => artifact.picture().catch(() => null))
  ipc.on('artifact-tell', (_e, key: string, page: number, message: { type: string }) => artifact.tell(key, page, message))
  ipc.handle('artifact-sites', (_e, key: string, sites: string[], choice: Site['choice']) => artifact.choose(key, sites, choice))
  ipc.handle('artifact-print', (_e, key: string) => reply(() => artifact.print(key)))
  ipc.handle('artifact-save', (_e, key: string, title: string) => reply(async () =>
    saveFile(window, `${title.slice(0, 100)}.pdf`, { name: 'PDF', extensions: ['pdf'] }, await artifact.pdf(key))))
  ipc.on('artifact-close', () => artifact.close())
  // These two come from the page around an artifact, and `hear` makes sure of that.
  ipcMain.on('artifact-connect', (event, page: number, path: string) => artifact.hear(event.senderFrame, { type: 'connect', page, path }))
  ipcMain.on('artifact-message', (event, page: number, data: unknown) => artifact.hear(event.senderFrame, { type: 'message', page, data }))
  ipc.handle('check-for-updates', () => updates.check())
  ipc.on('install-update', () => updates.install())
  anyIpc.on('point-at-image', (_e, address: string, name: string) => { pointedAt = { address, name } })
  anyIpc.on('open-external', (_e, url: string) => openExternal(url))
  anyIpc.on('notify', (event, title: string, body: string) => {
    if (windows().some((w) => w.isFocused()) || !Notification.isSupported()) return
    // A Mac already shows the app's own icon, and would put this one next to it.
    const notification = new Notification({ title, body, ...(isMac ? {} : { icon: join(resources, 'icon.png') }) })
    const from = quick.window
    notification.on('click', () => { if (from && from === quick.window && event.sender === from.webContents) quick.show(true); else show() })
    notification.show()
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.setAppUserModelId('com.webuiclient.app')
  app.on('second-instance', (_event, args) => { if (args.includes(QUICK_FLAG)) quickAsk(); else show() })
  const quit = (): void => {
    quitting = true
    quick.close()
  }
  app.on('before-quit', quit)
  if (isMac) {
    // Installing an update closes the windows before the app says that it is quitting.
    squirrel.on('before-quit-for-update', quit)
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
      quick.close()
      window?.webContents.send('signed-out', message)
    }
    artifact = new ArtifactView(client, store, () => window)
    artifact.onContents = addContextMenu
    artifact.news = (news) => window?.webContents.send('artifact', news)
    client.live.emit = tellLive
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
