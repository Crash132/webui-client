// Checks that an installed app finds, downloads and installs a newer version, and stays signed in.
// Usage: node scripts/update-test.mjs <installed app's executable> <folder with the newer build> <newer version>
import { spawnSync } from 'node:child_process'
import { createReadStream, existsSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, dirname, join } from 'node:path'
import { launch, newProfile, until } from './lib/launch.mjs'
import { SIGNED_IN, startServer } from './lib/server.mjs'

const [exe, folder, version] = process.argv.slice(2)
const run = (file, ...args) => spawnSync(file, args, { encoding: 'utf8' }).stdout.trim()
const powershell = (command) => run('powershell', '-NoProfile', '-Command', command)

const system = process.platform === 'darwin' ? {
  resources: join(dirname(exe), '../Resources'),
  installed: () => run('plutil', '-extract', 'CFBundleShortVersionString', 'raw', join(dirname(exe), '../Info.plist')),
  running: () => run('pgrep', '-f', `^${exe}`) !== '',
  stop: () => run('pkill', '-KILL', '-f', `^${exe}`)
} : {
  resources: join(dirname(exe), 'resources'),
  installed: () => powershell(`(Get-Item -ErrorAction SilentlyContinue '${exe}').VersionInfo.ProductVersion`),
  running: () => powershell(`(Get-Process | Where-Object Path -eq '${exe}').Count`) > 0,
  stop: () => powershell(`Get-Process | Where-Object Path -eq '${exe}' | Stop-Process -Force`)
}

const server = createServer((request, response) => {
  const file = join(folder, basename(new URL(request.url, 'http://localhost').pathname))
  console.log(request.method, request.url, existsSync(file))
  if (!existsSync(file)) return response.writeHead(404).end()
  response.writeHead(200, { 'content-length': statSync(file).size })
  createReadStream(file).pipe(response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

// Look for updates here instead of on GitHub.
writeFileSync(join(system.resources, 'app-update.yml'),
  `provider: generic\nurl: http://127.0.0.1:${server.address().port}\nupdaterCacheDirName: webui-client-updater\n`)

const profile = newProfile()
const app = await launch(exe, { profile })
await (await startServer()).signIn(app)
let last = ''
// Nothing is clicked: the app has to look for the update by itself.
await until('the update to download', 120, async () => {
  const status = JSON.stringify(await app.evaluate('window.app.state().then((s) => s.updates)'))
  if (status !== last) console.log(last = status)
  if (status.includes('error')) throw new Error('The update failed')
  return status.includes('ready')
})
void app.evaluate('window.app.installUpdate()')

await until('the new version to be installed', 120, () => system.installed().startsWith(version))
console.log('Installed', system.installed())
await until('the app to open again', 60, system.running)
console.log('The app opened again by itself')
system.stop()
await until('the app to close', 20, () => !system.running())

// A certificate from Apple names a team, and any app from the same team can use the Keychain key that another
// one made. The throwaway certificate has none, so macOS ties the key to that exact build. This allows the new
// build too, standing in for the team. It isn't done, or needed, with the real certificate.
if (process.env.TEST_KEYCHAIN) {
  const bundle = join(dirname(exe), '../..')
  const [, hash] = /^CDHash=(.+)$/m.exec(spawnSync('codesign', ['--display', '--verbose=4', bundle], { encoding: 'utf8' }).stderr)
  run('security', 'set-generic-password-partition-list', '-s', 'WebUI Client Safe Storage', '-S', `cdhash:${hash}`,
    '-k', 'test', process.env.TEST_KEYCHAIN)
}

const updated = await launch(exe, { profile, shows: SIGNED_IN })
console.log('The updated app is still signed in')
await updated.close()
process.exit()
