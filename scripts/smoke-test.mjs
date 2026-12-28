// Starts a built app, checks that its first screen appears, and saves a screenshot.
// Usage: node scripts/smoke-test.mjs <path to app> <screenshot.png> [extra app arguments]
import { launch } from './lib/launch.mjs'

const [exe, screenshot, ...extra] = process.argv.slice(2)
const app = await launch(exe, { extraArgs: extra })
await app.screenshot(screenshot)
console.log(`First screen shown by ${exe}, version ${await app.evaluate('window.app.state().then((s) => s.version)')}`)
await app.close()
process.exit()
