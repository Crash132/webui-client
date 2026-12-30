import { spawnSync } from 'node:child_process'
import { createReadStream, existsSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, dirname, join } from 'node:path'
import { until } from './launch.mjs'

export const isMac = process.platform === 'darwin'

export const run = (file, ...args) => {
  const { status, stdout, stderr } = spawnSync(file, args, { encoding: 'utf8' })
  if (status !== 0) console.log(`${file} ended with ${status}: ${stderr}`)
  return (stdout ?? '').trim()
}
export const powershell = (command) => run('powershell', '-NoProfile', '-Command', command)
const quiet = (file, ...args) => spawnSync(file, args, { encoding: 'utf8' }).stdout.trim()

/** The version of the app at this path, or nothing if there is none. */
export const installedVersion = (exe) => isMac
  ? quiet('plutil', '-extract', 'CFBundleShortVersionString', 'raw', join(dirname(exe), '../Info.plist'))
  : powershell(`(Get-Item -ErrorAction SilentlyContinue '${exe}').VersionInfo.ProductVersion`)

export const isRunning = (exe) => isMac
  ? quiet('pgrep', '-f', `^${exe}`) !== ''
  : powershell(`(Get-Process | Where-Object Path -eq '${exe}').Count`) > 0

export async function stop(exe) {
  if (isMac) quiet('pkill', '-KILL', '-f', `^${exe}`)
  else powershell(`Get-Process | Where-Object Path -eq '${exe}' | Stop-Process -Force`)
  await until('the app to close', 20, () => !isRunning(exe))
}

/** Makes an installed app look for updates in a folder on this computer instead of on GitHub. */
export async function offerUpdate(exe, folder) {
  const server = createServer((request, response) => {
    const file = join(folder, basename(new URL(request.url, 'http://localhost').pathname))
    console.log(request.method, request.url, existsSync(file))
    if (!existsSync(file)) return response.writeHead(404).end()
    response.writeHead(200, { 'content-length': statSync(file).size })
    createReadStream(file).pipe(response)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const resources = join(dirname(exe), isMac ? '../Resources' : 'resources')
  writeFileSync(join(resources, 'app-update.yml'),
    `provider: generic\nurl: http://127.0.0.1:${server.address().port}\nupdaterCacheDirName: webui-client-updater\n`)
}

/** Waits until the update is ready. Nothing is clicked: the app has to look for it by itself. */
export async function downloaded(app) {
  let last = ''
  await until('the update to download', 120, async () => {
    const status = JSON.stringify(await app.evaluate('window.app.state().then((s) => s.updates)'))
    if (status !== last) console.log(last = status)
    if (status.includes('error')) throw new Error('The update failed')
    return status.includes('ready')
  })
}

/**
 * A certificate from Apple names a team, and any app from the same team can use the Keychain key that another
 * one made. The throwaway certificate has none, so macOS ties the key to that exact build. This allows other
 * builds too, standing in for the team. It isn't done, or needed, with the real certificate.
 */
export function shareKeychainKey(...bundles) {
  if (!process.env.TEST_KEYCHAIN) return
  const hashes = bundles.map((bundle) =>
    /^CDHash=(.+)$/m.exec(spawnSync('codesign', ['--display', '--verbose=4', bundle], { encoding: 'utf8' }).stderr)[1])
  run('security', 'set-generic-password-partition-list', '-s', 'WebUI Client Safe Storage', '-S', hashes.map((hash) => `cdhash:${hash}`).join(),
    '-k', 'test', process.env.TEST_KEYCHAIN)
}
