// Checks how an installed Mac app behaves: the menus, the menu bar icon, closing and reopening the window,
// opening at login, and keeping the sign-in in the Keychain.
// Usage: node scripts/mac-test.mjs <installed .app> <folder for screenshots> [another build of the app to replace it with]
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { launch, newProfile, until } from './lib/launch.mjs'
import { SIGNED_IN, startServer } from './lib/server.mjs'

const [bundle, shots, replacement] = process.argv.slice(2)
const exe = join(bundle, 'Contents/MacOS/WebUI Client')
const run = (file, ...args) => {
  const { status, stdout, stderr } = spawnSync(file, args, { encoding: 'utf8', timeout: 60_000 })
  if (status !== 0) throw new Error(`${file} ${args.join(' ')} failed: ${stderr}`)
  return stdout.trim()
}
const ui = (script) => run('osascript', '-e', `tell application "System Events" to tell (first process whose bundle identifier is "com.webuiclient.app")\n${script}\nend tell`)
const check = (what, ok) => {
  if (!ok) throw new Error(`Failed: ${what}`)
  console.log(`OK: ${what}`)
}

const server = await startServer()
const profile = newProfile()
let app = await launch(exe, { profile })
await server.signIn(app)
await app.close()
app = await launch(exe, { profile, shows: SIGNED_IN })
check('the sign-in is still there after closing and opening the app', true)

const menus = ui('get name of menu bar items of menu bar 1')
check(`the menu bar is complete: ${menus}`, menus.endsWith('Yavlo, File, Edit, View, Window, Help'))
check('there is a menu bar icon', ui('get count of menu bar items of menu bar 2') === '1')

const shows = (text) => app.evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`)
ui('set frontmost to true')
ui('keystroke "," using command down')
await until('Cmd+, to open the settings', 10, () => shows('Match macOS'))
await app.screenshot(join(shots, 'settings.png'))
// The app answers with an error if macOS doesn't have the login item switched on afterwards.
const openAtLogin = (on) => app.evaluate(`window.app.setSettings({ openAtLogin: ${on} }).then((r) => r.error ?? r.settings.openAtLogin)`)
check('open at login can be turned on', await openAtLogin(true) === true)
check('macOS has the login item', run('sudo', 'sfltool', 'dumpbtm').includes('com.webuiclient.app'))
check('open at login can be turned off again', await openAtLogin(false) === false)
ui('key code 53') // Escape
await until('Escape to close the settings', 10, async () => !(await shows('Match macOS')))

// The window buttons and the app's own must not overlap, with and without the sidebar.
const firstButton = () => app.evaluate(`Math.min(...[...document.querySelectorAll('.sidebar-top button, .top button')].map((b) => b.getBoundingClientRect().left))`)
const buttonsEnd = () => {
  const [windowLeft, left, width] = ui('get {item 1 of (get position of window 1), item 1 of (get position of button 2 of window 1), item 1 of (get size of button 2 of window 1)}').split(', ').map(Number)
  return left - windowLeft + width
}
const windows = () => Number(ui('get count of windows'))
run('screencapture', '-x', join(shots, 'screen.png'))
// macOS can leave the window out of its list for a moment.
if (windows() !== 1) {
  const all = run('osascript', '-e', 'tell application "System Events" to get {name, unix id, visible, frontmost, count of windows} of (every process whose bundle identifier is "com.webuiclient.app")')
  console.log(`macOS lists ${windows()} windows. Apps: ${all}`)
  await until('macOS to list the window', 10, () => windows() === 1)
}
check(`the sidebar is clear of the window buttons (${buttonsEnd()} < ${await firstButton()})`, buttonsEnd() < await firstButton())
ui('keystroke "b" using command down')
await until('Cmd+B to hide the sidebar', 10, () => app.evaluate(`!document.querySelector('.sidebar')`))
check(`so is the chat without it (${buttonsEnd()} < ${await firstButton()})`, buttonsEnd() < await firstButton())
run('screencapture', '-x', join(shots, 'screen-no-sidebar.png'))
ui('keystroke "b" using command down')

ui('keystroke "w" using command down')
await until('Cmd+W to close the window', 10, () => windows() === 0)
check('the app keeps running without its window', await app.evaluate('1 + 1') === 2)
check('and stays in the Dock', ui('get background only') === 'false')
run('open', bundle) // Does the same as clicking the Dock icon.
await until('the window to come back', 10, () => windows() === 1)
check('opening it again brings the window back', true)

const isFullScreen = () => app.evaluate('innerHeight === screen.height')
ui('keystroke "f" using {command down, control down}')
await until('the window to fill the screen', 15, isFullScreen)
// It still moves for about half a second, and macOS doesn't pass shortcuts on to the app until that is over.
await new Promise((resolve) => setTimeout(resolve, 3000))
ui('keystroke "w" using command down')
await until('Cmd+W to close the full-screen window', 15, () => windows() === 0)
run('open', bundle)
await until('the window to come back', 10, () => windows() === 1)
check('a full-screen window can be closed and comes back as a normal one', !(await isFullScreen()))

ui('keystroke "q" using command down')
await until('Cmd+Q to quit', 20, () => spawnSync('pgrep', ['-f', `^${exe}`]).status !== 0)
check('Cmd+Q quits', true)

if (replacement) {
  // macOS keeps the Keychain key from a build with another signature. The app has to notice that by itself,
  // because its password prompt would block this test.
  run('rm', '-rf', bundle)
  run('ditto', replacement, bundle)
  app = await launch(exe, { profile, shows: 'you need to sign in again' })
  check('a differently signed build asks to sign in again, and says why', await shows('Sign in to Test server'))
  await app.screenshot(join(shots, 'sign-in-again.png'))
  await server.signIn(app)
  await app.close()
  app = await launch(exe, { profile, shows: SIGNED_IN })
  check('and keeps the new sign-in', true)
  await app.close()
}
process.exit()
