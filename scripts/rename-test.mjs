// Checks that a version from before the app was renamed updates to this one: still signed in, with the same settings,
// no second copy, and with its shortcuts, Dock icon and opening at login pointing to the new app.
//
// It uses the real settings folder, shortcuts and Dock, so it only runs on GitHub's machines.
// Usage: node scripts/rename-test.mjs <installed old app's executable> <folder with the newer build> <newer version> <how>
//   restart  Chooses Restart in the app.
//   quit     Quits the app, which installs the update without opening it again.
//   by-hand  Puts the new version there without using the update: with the installer, or from the disk image.
import assert from 'node:assert/strict'
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { launch, until } from './lib/launch.mjs'
import { SIGNED_IN, startServer } from './lib/server.mjs'
import { downloaded, installedVersion, isMac, isRunning, offerUpdate, powershell, run, shareKeychainKey, stop } from './lib/updates.mjs'

if (!process.env.CI) throw new Error('This would change your own settings')
const [oldExe, folder, version, how] = process.argv.slice(2)
const OLD = 'WebUI Client'
const NEW = 'Yavlo'
const oldBundle = join(dirname(oldExe), '../..')
const newBundle = join(dirname(oldBundle), `${NEW}.app`)
const newExe = isMac ? join(newBundle, 'Contents/MacOS', OLD) : join(dirname(oldExe), `${NEW}.exe`)
const appData = isMac ? join(homedir(), 'Library/Application Support') : process.env.APPDATA
const check = (what, actual, expected) => {
  const ok = isDeepStrictEqual(actual, expected)
  console.log(ok ? `OK: ${what}` : `FAILED: ${what}\n  expected ${JSON.stringify(expected)}\n  but got  ${JSON.stringify(actual)}`)
  if (!ok) process.exitCode = 1 // Carries on, to show everything that is wrong at once.
}

const desktop = isMac ? '' : powershell("[Environment]::GetFolderPath('Desktop')")
const startMenu = isMac ? '' : powershell("[Environment]::GetFolderPath('Programs')")
const taskbar = join(appData, 'Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar')
const target = (link) => existsSync(link) ? powershell(`(New-Object -ComObject WScript.Shell).CreateShortcut('${link}').TargetPath`) : 'missing'
const runAtLogin = () => powershell(`(Get-ItemProperty HKCU:/Software/Microsoft/Windows/CurrentVersion/Run).'com.webuiclient.app'`)
const dock = () => run('defaults', 'read', 'com.apple.dock')
const loginItems = () => run('sudo', 'sfltool', 'dumpbtm')

// Everything someone may have set up in the old version.
const settings = {
  theme: 'dark', textSize: 'large', instructions: 'Keep it short.', temperature: 0.3, sendWithEnter: false,
  openAtLogin: true, closeToTray: how !== 'quit'
}
if (isMac && how !== 'quit') { // There, the Dock only shows the app because it's open.
  const url = `file://${encodeURI(oldBundle)}/`
  const icon = '<dict><key>tile-data</key><dict><key>bundle-identifier</key><string>com.webuiclient.app</string>'
    + `<key>file-data</key><dict><key>_CFURLString</key><string>${url}</string><key>_CFURLStringType</key><integer>15</integer></dict>`
    + `<key>file-label</key><string>${OLD}</string></dict><key>tile-type</key><string>file-tile</string></dict>`
  // The first time that a new Dock starts again, it goes back to the icons that a Mac comes with.
  await until('the old app to stay in the Dock', 60, async () => {
    run('defaults', 'write', 'com.apple.dock', 'persistent-apps', '-array-add', icon)
    run('killall', 'Dock')
    await new Promise((resolve) => setTimeout(resolve, 5000))
    return run('defaults', 'read', 'com.apple.dock', 'persistent-apps').includes(url)
  })
}
await offerUpdate(oldExe, folder)
let app = await launch(oldExe, { profile: null })
const server = await startServer()
await server.signIn(app)
const changed = await app.evaluate(`window.app.setSettings(${JSON.stringify(settings)})`)
check('the old version takes the settings', changed.error, undefined)
const remembered = () => app.evaluate(`window.app.state().then(({ settings, serverUrl, user }) => ({ settings, serverUrl, user }))`)
const before = await remembered()
const savedSignIn = () => JSON.parse(readFileSync(join(appData, OLD, 'config.json'), 'utf8')).auth
const signInBefore = savedSignIn()
assert.ok(signInBefore)
console.log('Before:', JSON.stringify(before))
if (isMac) {
  shareKeychainKey(oldBundle, join(folder, 'mac-arm64', `${NEW}.app`))
  assert.match(loginItems(), /WebUI%20Client\.app/)
} else {
  console.log('Opens at login:', runAtLogin())
  assert.match(runAtLogin(), /WebUI Client\.exe/)
  cpSync(join(startMenu, `${OLD}.lnk`), join(taskbar, `${OLD}.lnk`), { recursive: true })
  cpSync(join(startMenu, `${OLD}.lnk`), join(taskbar, 'Chat.lnk')) // Someone may have given it another name.
  if (how === 'quit') rmSync(join(desktop, `${OLD}.lnk`)) // One that the user deleted has to stay away.
}

if (how === 'by-hand') {
  await app.close()
  await stop(oldExe)
  if (isMac) {
    run('ditto', join(folder, 'mac-arm64', `${NEW}.app`), newBundle)
    run('open', newBundle)
  } else {
    console.log(run('powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/click-through.ps1',
      join(folder, readdirSync(folder).find((name) => name.endsWith('.exe')))))
  }
} else {
  await downloaded(app)
  if (how === 'restart') void app.evaluate('window.app.installUpdate()')
  else if (isMac) run('osascript', '-e', 'tell application id "com.webuiclient.app" to quit')
  else await app.close()
}

if (how === 'quit') {
  // Nothing has opened the new version yet, so all of the old ways to open it have to work.
  const installed = isMac ? oldExe : newExe
  await until('the new version to be installed', 120, () => installedVersion(installed).startsWith(version))
  if (isMac) {
    await new Promise((resolve) => setTimeout(resolve, 5000))
    check('the app is not opened', isRunning(oldExe), false)
    run('open', oldBundle) // As the Dock icon does.
  }
}
if (isMac || how !== 'quit') {
  await until('the renamed app to be there', 120, () => installedVersion(newExe).startsWith(version))
  await until('the app to open again', 60, () => isRunning(newExe))
  console.log('The app opened again by itself')
  if (isMac && how === 'by-hand') await until('the old app to go away', 30, () => !existsSync(oldBundle))
  await new Promise((resolve) => setTimeout(resolve, 5000))
  await stop(newExe)
}

if (isMac) {
  check('there is one copy of the app', readdirSync(dirname(oldBundle)).filter((name) => [`${OLD}.app`, `${NEW}.app`].includes(name)), [`${NEW}.app`])
  const found = (pattern) => [...new Set(dock().match(pattern))]
  check('the Dock icon opens the new app', found(/file:.*(WebUI|Yavlo).*(?=")/g), ['file:///Applications/Yavlo.app/'])
  check('and has the new name', found(/"file-label" = .*(WebUI|Yavlo).*(?=;)/g), ['"file-label" = Yavlo'])
  const names = run('osascript', '-e', 'tell application "System Events" to get name of UI elements of list 1 of application process "Dock"')
  check('and is there once', names.match(/WebUI Client|Yavlo/g), [NEW])
  const reports = join(homedir(), 'Library/Logs/DiagnosticReports')
  check('nothing crashed', existsSync(reports) ? readdirSync(reports).filter((name) => /WebUI|Yavlo/.test(name)) : [], [])
  const items = loginItems()
  check('macOS opens the new app at login', [items.includes('/Applications/Yavlo.app/'), items.includes('WebUI%20Client.app')], [true, false])
} else {
  const files = readdirSync(dirname(oldExe))
  check('there is one copy of the app', files.filter((name) => name.endsWith('.exe')).sort(), [`Uninstall ${NEW}.exe`, `${NEW}.exe`])
  check('it is still in the same folder', readdirSync(dirname(dirname(oldExe))).filter((name) => [OLD, NEW].includes(name)), [OLD])
  check('Windows lists it once, under its new name', powershell(`Get-ChildItem HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall |
    Get-ItemProperty | Where-Object DisplayName -match '${OLD}|${NEW}' | ForEach-Object DisplayName`), `${NEW} ${version}`)
  check('the Start menu opens the new app', [target(join(startMenu, `${NEW}.lnk`)), target(join(startMenu, `${OLD}.lnk`))], [newExe, 'missing'])
  check('so does the desktop', [target(join(desktop, `${NEW}.lnk`)), target(join(desktop, `${OLD}.lnk`))], [how === 'quit' ? 'missing' : newExe, 'missing'])
  check('so does the taskbar', target(join(taskbar, `${OLD}.lnk`)), newExe)
  check('and so does signing in to Windows', runAtLogin(), `"${newExe}"${settings.closeToTray ? ' --hidden' : ''}`)
  await until('Windows to know the app by its new name', 60, () => powershell('Get-StartApps | Where-Object AppID -eq com.webuiclient.app | ForEach-Object Name') === NEW)
}

check('the saved sign-in is untouched', savedSignIn(), signInBefore)
app = await launch(newExe, { profile: null, shows: SIGNED_IN })
if (!isMac) await until('the other taskbar icon to open the new app', 10, () => target(join(taskbar, 'Chat.lnk')) === newExe)
check('the app is still signed in', await app.evaluate('window.app.state().then((s) => s.version)'), version)
const after = await remembered()
// A newer version can have settings that the old one didn't know.
for (const key of Object.keys(after.settings)) if (!(key in before.settings)) delete after.settings[key]
check('and has the same settings', after, before)
await app.screenshot(join('shots', `renamed-${how}.png`))
check('it uses the old settings folder', [existsSync(join(appData, OLD)), existsSync(join(appData, NEW))], [true, false])
if (isMac) check('and can still open at login', (await app.evaluate('window.app.setSettings({ openAtLogin: true })')).error, undefined)
await app.close()
await stop(newExe)
process.exit(process.exitCode)
