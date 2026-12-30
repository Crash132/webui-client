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
  edit('src/main/rename.ts', /\['-c', '[^']*', /, "['/tmp/reopen.sh', ")
  edit('src/main/index.ts', 'if (!app.requestSingleInstanceLock()) {', `const locked = app.requestSingleInstanceLock()
require('node:fs').appendFileSync('/tmp/reopen.log', new Date().toISOString() + ' start ' + process.pid + ' ' + process.execPath + ' lock ' + locked + '\\n')
app.on('quit', (_, code) => require('node:fs').appendFileSync('/tmp/reopen.log', new Date().toISOString() + ' quit ' + process.pid + ' ' + code + '\\n'))
if (!locked) {`)
  process.exit()
}

const START = `pid=$1; shift
say() { echo "$(date -u +%H:%M:%S) $*" >> /tmp/reopen.log; }
while kill -0 "$pid" 2> /dev/null; do sleep 0.1; done
say "old one is gone"
`
const ways = {
  current: START + 'out=$(/usr/bin/open "$@" 2>&1); say "open: $? $out"\n',
  retry: START + `for i in 1 2 3 4 5 6 7 8 9 10; do
  out=$(/usr/bin/open "$@" 2>&1); say "open: $? $out"
  sleep 1
  pgrep -qf '^${NEW}/Contents/MacOS/' && exit
done
`
}
const icon = `<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>file://${encodeURI(OLD)}/</string><key>_CFURLStringType</key><integer>15</integer></dict><key>file-label</key><string>WebUI Client</string></dict><key>tile-type</key><string>file-tile</string></dict>`

async function once(way, inDock) {
  quiet('pkill', '-f', '^/Applications/(Yavlo|WebUI Client).app/')
  await wait(1)
  for (const path of [OLD, NEW, '/tmp/reopen.log']) rmSync(path, { recursive: true, force: true })
  writeFileSync('/tmp/reopen.sh', ways[way])
  run('ditto', process.argv[3], OLD)
  if (inDock) {
    run('defaults', 'write', 'com.apple.dock', 'persistent-apps', '-array', icon)
    quiet('killall', '-KILL', 'Dock')
    await wait(2)
  }
  const started = Date.now()
  run('open', OLD)
  const running = () => quiet('pgrep', '-f', `^${NEW}/Contents/MacOS/`)
  while (Date.now() - started < 15_000 && !running()) await wait(0.2)
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  await wait(1.5)
  if (running()) return seconds
  console.log(`-- not open after ${seconds} s; there: ${existsSync(OLD)} ${existsSync(NEW)}\n${read('/tmp/reopen.log')}`)
  console.log(quiet('log', 'show', '--last', '20s', '--style', 'compact', '--predicate',
    '(process == "open" OR process == "launchservicesd" OR process == "CoreServicesUIAgent" OR process == "runningboardd" OR process == "lsd") AND (eventMessage CONTAINS[c] "webuiclient" OR eventMessage CONTAINS[c] "Yavlo" OR process == "open")').split('\n').slice(-60).map((line) => line.slice(0, 300)).join('\n'))
}

for (const [way, inDock, times] of [['current', true, 25], ['current', false, 10], ['retry', true, 15]]) {
  const results = []
  for (let i = 0; i < times; i++) results.push(await once(way, inDock) ?? 'FAILED')
  console.log(`== ${way}, ${inDock ? 'in the Dock' : 'not in the Dock'}: ${results.join(' ')}\nlast log:\n${read('/tmp/reopen.log')}`)
}
