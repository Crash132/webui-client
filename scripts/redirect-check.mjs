// One-off: checks that an installed version finds and downloads updates from a repository that was renamed on GitHub.
// Zulip's app is one (zulip-electron is now zulip-desktop), and its releases are made in the same way.
import { readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { launch, until } from './lib/launch.mjs'
import { isMac, stop } from './lib/updates.mjs'

const exe = process.argv[2]
for (let url of ['releases.atom', 'releases/latest'].map((path) => `https://github.com/zulip/zulip-electron/${path}`)) {
  for (let hops = 0; url && hops < 5; hops++) {
    const response = await fetch(url, { redirect: 'manual', headers: { accept: 'application/json' } })
    console.log(response.status, url)
    url = response.headers.get('location')
  }
}
writeFileSync(join(dirname(exe), isMac ? '../Resources' : 'resources', 'app-update.yml'),
  'provider: github\nowner: zulip\nrepo: zulip-electron\nupdaterCacheDirName: redirect-check\n')
const app = await launch(exe)
let last = ''
let version = ''
await until('the download', 400, async () => {
  const status = await app.evaluate('window.app.state().then((s) => s.updates)')
  if (status.state !== last) console.log(JSON.stringify(status))
  last = status.state
  version ||= status.version ?? ''
  // Killed before it can install. A Mac refuses the download at the end, because it isn't signed by the same people.
  return status.state === 'ready' || (status.state === 'error' && version)
})
await stop(exe)
const cache = join(isMac ? join(homedir(), 'Library/Caches') : process.env.LOCALAPPDATA, 'redirect-check/pending')
const files = readdirSync(cache).map((name) => `${name} ${statSync(join(cache, name)).size}`)
console.log('Found version', version, 'and downloaded', files)
if (!files.some((file) => /\.(exe|zip) \d{8,}/.test(file))) throw new Error('Nothing was downloaded')
process.exit()
