// Temporary: renames the app many times over, to see why it sometimes doesn't open again.
// `patch` makes the app write down what happens, `run` goes through the renames.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
const OLD = '/Applications/WebUI Client.app', NEW = '/Applications/Yavlo.app'
const wait = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))
const run = (file, ...args) => execFileSync(file, args, { encoding: 'utf8' })
const quiet = (file, ...args) => spawnSync(file, args, { encoding: 'utf8' }).stdout.trim()
const read = (path) => existsSync(path) ? readFileSync(path, 'utf8').trim() : ''

if (process.argv[2] === 'patch') {
  const edit = (path, from, to) => {
    const before = readFileSync(path, 'utf8')
    const after = before.replace(from, to)
    if (after === before) throw new Error(`Nothing to change in ${path}`)
    writeFileSync(path, after)
  }
  edit('src/main/rename.ts', "stdio: 'ignore' })", "stdio: ['ignore', 'ignore', require('node:fs').openSync('/tmp/reopen.log', 'a')] })")
  edit('src/main/index.ts', 'if (!app.requestSingleInstanceLock()) {', `const locked = app.requestSingleInstanceLock()
require('node:fs').appendFileSync('/tmp/reopen.log', new Date().toISOString() + ' start ' + process.pid + ' ' + process.execPath + ' lock ' + locked + '\\n')
if (!locked) {`)
  process.exit()
}

const shown = () => quiet('osascript', '-e', 'tell application "System Events" to get name of UI elements of list 1 of application process "Dock"').split(', ').filter((name) => /WebUI|Yavlo/.test(name)).join(', ')
const icon = `<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>file://${encodeURI(OLD)}/</string><key>_CFURLStringType</key><integer>15</integer></dict><key>file-label</key><string>WebUI Client</string></dict><key>tile-type</key><string>file-tile</string></dict>`

async function once(inDock) {
  quiet('pkill', '-f', '^/Applications/(Yavlo|WebUI Client).app/')
  await wait(1)
  for (const path of [OLD, NEW, '/tmp/reopen.log']) rmSync(path, { recursive: true, force: true })
  run('ditto', process.argv[3], OLD)
  quiet('defaults', 'delete', 'com.apple.dock')
  quiet('killall', '-KILL', 'Dock')
  await wait(5)
  if (inDock) {
    for (let i = 0; i < 5 && !run('defaults', 'export', 'com.apple.dock', '-').includes('WebUI'); i++) {
      run('defaults', 'write', 'com.apple.dock', inDock, '-array', icon)
      quiet('killall', 'Dock')
      await wait(5)
    }
  }
  const started = Date.now()
  run('open', OLD)
  const running = () => quiet('pgrep', '-f', `^${NEW}/Contents/MacOS/`)
  while (Date.now() - started < 15_000 && !running()) await wait(0.2)
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  await wait(1.5)
  const dock = () => (run('defaults', 'export', 'com.apple.dock', '-').match(/<key>(persistent|recent)-apps<\/key>|file:[^<]*(WebUI|Yavlo)[^<]*/g) ?? []).join(' ')
  const crashes = quiet('sh', '-c', 'ls ~/Library/Logs/DiagnosticReports | grep -c "WebUI\\|Yavlo"')
  if (true) console.log(`${seconds} ${dock()} | crash reports: ${crashes}`)
  if (running()) return seconds
  console.log(`-- not open after ${seconds} s; there: ${existsSync(OLD)} ${existsSync(NEW)}\n${read('/tmp/reopen.log')}`)
  console.log(quiet('log', 'show', '--last', '20s', '--style', 'compact', '--predicate',
    '(process == "open" OR process == "launchservicesd" OR process == "CoreServicesUIAgent" OR process == "lsd") AND (eventMessage CONTAINS[c] "webuiclient" OR eventMessage CONTAINS[c] "Yavlo" OR process == "open")').split('\n').slice(-25).map((line) => line.slice(0, 300)).join('\n'))
}

for (const inDock of ['', 'persistent-apps', 'recent-apps']) {
  for (let i = 0; i < (inDock ? 3 : 6); i++) {
    console.log(`== ${inDock || 'nowhere'}: ${await once(inDock) ?? 'FAILED'}`)
    const dock = () => (run('defaults', 'export', 'com.apple.dock', '-').match(/<key>(persistent|recent)-apps<\/key>|file:[^<]*(WebUI|Yavlo)[^<]*/g) ?? []).join(' ')
    console.log(`   shown while open: ${shown()}`)
    quiet('pkill', '-f', '^/Applications/Yavlo.app/')
    await wait(2)
    console.log(`   shown when closed: ${shown()}`)
    quiet('killall', 'Dock') // Makes it save what it knows.
    await wait(3)
    console.log(`   saved: ${dock()}\n   shown after the Dock restarted: ${shown()}`)
  }
}
console.log(quiet('sh', '-c', `cd ~/Library/Logs/DiagnosticReports; ls | grep "WebUI\\|Yavlo" | cut -d- -f1 | sort | uniq -c
for f in $(ls | grep "WebUI\\|Yavlo" | tr ' ' '?' | tail -2); do echo "== $f"; tail -n +2 "$f" | jq -c '{procName, procPath, procLaunch, captureTime, parentProc, exception, termination, asi, thread: (.threads[] | select(.triggered) | {name, queue, frames: [.frames[:14][] | .symbol]})}' 2>&1; done`))
