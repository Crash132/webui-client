// Temporary: shows what the Dock does with its settings while they are changed.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, renameSync, rmSync } from 'node:fs'
import { moveInDock } from '../src/shared/dock.ts'
const OLD = '/Applications/WebUI Client.app', NEW = '/Applications/Yavlo.app'
const run = (file, args, input) => execFileSync(file, args, { encoding: 'utf8', input })
const quiet = (file, args) => { const r = spawnSync(file, args, { encoding: 'utf8' }); return `${r.status} ${r.stderr.trim()}` }
const wait = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))
const settings = () => run('defaults', ['export', 'com.apple.dock', '-'])
const icons = () => (settings().match(/(<key>(persistent-apps|recent-apps|persistent-others)<\/key>|file:[^<]*(WebUI|Yavlo)[^<]*|<string>(WebUI Client|Yavlo)<\/string>)/g) ?? []).map((x) => x.replace(/<\/?(key|string)>/g, '')).join(' ')
const pid = () => spawnSync('pgrep', ['-x', 'Dock'], { encoding: 'utf8' }).stdout.trim()
const start = Date.now()
const log = (...what) => console.log(((Date.now() - start) / 1000).toFixed(1), ...what)
const make = (path) => run('osacompile', ['-o', path, '-e', 'delay 20'])
async function setUp() {
  quiet('pkill', ['-x', 'applet'])
  for (const path of [OLD, NEW]) rmSync(path, { recursive: true, force: true })
  make(OLD)
  const icon = `<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>file://${encodeURI(OLD)}/</string><key>_CFURLStringType</key><integer>15</integer></dict><key>file-label</key><string>WebUI Client</string></dict><key>tile-type</key><string>file-tile</string></dict>`
  quiet('defaults', ['delete', 'com.apple.dock'])
  quiet('killall', ['Dock'])
  await wait(5)
  for (let i = 0; i < 8; i++) {
    run('defaults', ['write', 'com.apple.dock', 'persistent-apps', '-array-add', icon])
    quiet('killall', ['Dock'])
    await wait(5)
    if (icons().includes('WebUI')) break
  }
  log('  set up:', icons(), '| Dock', pid())
}
async function change(signal) {
  const before = settings()
  const after = moveInDock(before, OLD, NEW)
  log('  changed:', before !== after)
  run('defaults', ['import', 'com.apple.dock', '-'], after)
  log('  written:', icons(), '| kill:', quiet('killall', signal ? [signal, 'Dock'] : ['Dock']))
}
async function watch(seconds = 12) {
  let last
  for (let i = 0; i < seconds * 2; i++) {
    const now = `${icons()} | Dock ${pid()}`
    if (now !== last) log('   ', now)
    last = now
    await wait(0.5)
  }
}
const ways = {
  'both there, nothing opened': async () => { make(NEW); await change() },
  'both there, new one just opened': async () => { make(NEW); run('open', [NEW]); await change() },
  'both there, just opened, SIGKILL': async () => { make(NEW); run('open', [NEW]); await change('-KILL') },
  'both there, opened 4 s ago': async () => { make(NEW); run('open', [NEW]); await wait(4); await change() },
  'both there, Dock settled for 12 s first': async () => { make(NEW); await wait(12); run('open', [NEW]); await wait(1); await change() },
  'renamed, settings left alone': async () => { renameSync(OLD, NEW) },
  'renamed and changed': async () => { renameSync(OLD, NEW); await change() }
}
for (const [name, go] of Object.entries(ways)) {
  log(`== ${name}`)
  try { await setUp(); await go(); await watch() } catch (e) { log('  error', e.message, existsSync(OLD), existsSync(NEW)) }
}
