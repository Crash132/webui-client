// Checks on Windows that an installed app finds, downloads and installs a newer version.
// Usage: node scripts/update-test.mjs <installed exe> <folder with the newer build> <newer version>
import { spawnSync } from 'node:child_process'
import { createReadStream, existsSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, dirname, join } from 'node:path'
import { launch, until } from './lib/launch.mjs'

const [exe, folder, version] = process.argv.slice(2)
const powershell = (command) => spawnSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).stdout.trim()

const server = createServer((request, response) => {
  const file = join(folder, basename(new URL(request.url, 'http://localhost').pathname))
  console.log(request.method, request.url, existsSync(file))
  if (!existsSync(file)) return response.writeHead(404).end()
  response.writeHead(200, { 'content-length': statSync(file).size })
  createReadStream(file).pipe(response)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

// Look for updates here instead of on GitHub.
writeFileSync(join(dirname(exe), 'resources/app-update.yml'),
  `provider: generic\nurl: http://127.0.0.1:${server.address().port}\nupdaterCacheDirName: webui-client-updater\n`)

const app = await launch(exe)
let last = ''
// Nothing is clicked: the app has to look for the update by itself.
await until('the update to download', 120, async () => {
  const status = JSON.stringify(await app.evaluate('window.app.state().then((s) => s.updates)'))
  if (status !== last) console.log(last = status)
  if (status.includes('error')) throw new Error('The update failed')
  return status.includes('ready')
})
void app.evaluate('window.app.installUpdate()')

const installed = () => powershell(`(Get-Item -ErrorAction SilentlyContinue '${exe}').VersionInfo.ProductVersion`)
await until('the new version to be installed', 120, () => installed().startsWith(version))
console.log('Installed', installed())
await until('the app to open again', 60, () => powershell(`(Get-Process | Where-Object Path -eq '${exe}').Count`) > 0)
console.log('The app opened again by itself')
powershell(`Get-Process | Where-Object Path -eq '${exe}' | Stop-Process -Force`)
process.exit()
