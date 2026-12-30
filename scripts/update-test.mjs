// Checks that an installed app finds, downloads and installs a newer version, and stays signed in.
// Usage: node scripts/update-test.mjs <installed app's executable> <folder with the newer build> <newer version>
import { dirname, join } from 'node:path'
import { launch, newProfile, until } from './lib/launch.mjs'
import { SIGNED_IN, startServer } from './lib/server.mjs'
import { downloaded, installedVersion, isRunning, offerUpdate, shareKeychainKey, stop } from './lib/updates.mjs'

const [exe, folder, version] = process.argv.slice(2)

await offerUpdate(exe, folder)
const profile = newProfile()
const app = await launch(exe, { profile })
await (await startServer()).signIn(app)
await downloaded(app)
void app.evaluate('window.app.installUpdate()')

await until('the new version to be installed', 120, () => installedVersion(exe).startsWith(version))
console.log('Installed', installedVersion(exe))
await until('the app to open again', 60, () => isRunning(exe))
console.log('The app opened again by itself')
await stop(exe)
shareKeychainKey(join(dirname(exe), '../..'))

const updated = await launch(exe, { profile, shows: SIGNED_IN })
console.log('The updated app is still signed in')
await updated.close()
process.exit()
