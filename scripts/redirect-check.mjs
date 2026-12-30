// One-off: checks that an installed version finds and downloads updates from a repository that was renamed on GitHub.
// It takes someone else's app that did, and whose releases are made in the same way.
import { readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { launch, until } from './lib/launch.mjs'
import { isMac, stop } from './lib/updates.mjs'

const exe = process.argv[2]
const get = (url) => fetch(url, { redirect: 'manual', headers: { accept: 'application/json' } })
let renamed
for (const name of ['th-ch/youtube-music', 'zeit/hyper', 'jeffvli/sonixd', 'beekeeper-studio/ultimate-releases', 'getinsomnia/insomnia', 'gschier/insomnia', 'zulip/zulip-electron']) {
  let works = true
  for (const path of ['releases.atom', 'releases/latest', `releases/latest/download/latest${isMac ? '-mac' : ''}.yml`]) {
    let url = `https://github.com/${name}/${path}`
    for (let hops = 0; url && hops < 6; hops++) {
      const response = await get(url)
      console.log(response.status, url.replace(/\?.*/, '?…'))
      if (hops === 0 && response.status !== 301 || response.status >= 400) works = false
      url = response.headers.get('location')
      // The Mac app updates from a zip, which not everyone has.
      if (isMac && !url && path.endsWith('.yml') && !(await response.text()).includes('.zip')) works = false
    }
  }
  if (works) { renamed = name; break }
}
if (!renamed) throw new Error('None of these are redirected')
const [owner, repo] = renamed.split('/')
console.log('Using', renamed)
writeFileSync(join(dirname(exe), isMac ? '../Resources' : 'resources', 'app-update.yml'),
  `provider: github\nowner: ${owner}\nrepo: ${repo}\nupdaterCacheDirName: redirect-check\n`)
const app = await launch(exe, { stdio: 'inherit' })
let last = ''
let version = ''
await until('the download', 400, async () => {
  const status = await app.evaluate('window.app.state().then((s) => s.updates)')
  if (status.state !== last) console.log(JSON.stringify(status))
  last = status.state
  if (last === 'error' && !version) throw new Error('No update was found')
  version ||= status.version ?? ''
  // Killed before it can install. A Mac refuses the download at the end, because it isn't signed by the same people.
  return status.state === 'ready' || (status.state === 'error' && version)
})
await stop(exe)
const cache = join(isMac ? join(homedir(), 'Library/Caches') : process.env.LOCALAPPDATA, 'redirect-check/pending')
const files = readdirSync(cache).map((name) => `${name} ${statSync(join(cache, name)).size}`)
console.log('Found version', version, 'and downloaded', files)
if (!files.some((file) => /\.(exe|zip|7z) \d{6,}/.test(file))) throw new Error('Nothing was downloaded')
process.exit()
