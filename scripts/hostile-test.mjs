// Opens an artifact that tries every way out, in a built app, and checks that nothing gets out: no connection, no name
// that is looked up, also once one site is allowed.
// Usage: node scripts/hostile-test.mjs <path to app> <folder for screenshots> [extra app arguments]
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { ARTIFACTS, OUTSIDE } from './lib/artifacts.mjs'
import { dialogs } from './lib/dialogs.mjs'
import { launch, newProfile, until } from './lib/launch.mjs'
import { SIGNED_IN, startServer } from './lib/server.mjs'

const [exe, folder, ...extraArgs] = process.argv.slice(2)
const shots = resolve(folder)
const check = (what, ok, more = '') => {
  if (!ok) throw new Error(`Failed: ${what} ${more}`)
  console.log(`OK: ${what}`)
}
process.on('uncaughtException', async (error) => {
  // Shows up on the run's page on GitHub.
  console.log(`::error::${String(error.stack ?? error).replace(/\n/g, '%0A')}`)
  await dialogs.screen(join(shots, 'hostile-failure.png')).catch(() => {})
  process.exit(1)
})
/** A real site that is there wherever this runs, and that the artifact gets to use once it is allowed. */
const REAL = 'registry.npmjs.org'
const online = await fetch(`https://${REAL}/`).then(() => true, () => false)
if (!online && process.env.CI) throw new Error(`Can't reach ${REAL}`)

// Stands for anything on this computer or the network. Nothing may ever arrive here.
const caught = []
/**
 * Takes connections and calls on one port, and returns that port. Windows can refuse a port for one that is free for
 * the other, and does so for many in a row, so this tries a lot of them.
 */
async function setTrap(tries = 500) {
  const trap = createServer((socket) => {
    socket.on('error', () => {})
    socket.once('data', (data) => { caught.push(data.toString('latin1').slice(0, 80)); socket.destroy() })
    caught.push('a connection')
  }).listen(0, '127.0.0.1')
  await once(trap, 'listening')
  const calls = createSocket('udp4').on('message', () => caught.push('a call')).bind(trap.address().port, '127.0.0.1')
  try {
    await once(calls, 'listening')
    return trap.address().port
  } catch (e) {
    trap.close()
    calls.close()
    if (tries <= 1 || !['EACCES', 'EADDRINUSE'].includes(e.code)) throw e
    return setTrap(tries - 1)
  }
}
const port = await setTrap()

const server = await startServer({ artifacts: true, trap: `http://127.0.0.1:${port}` })
const profile = newProfile()
let app = await launch(exe, { profile, extraArgs })
await server.signIn(app)
await app.close()
// Chromium's own record of what it looks up and connects to.
const record = join(profile, 'network.json')
app = await launch(exe, { profile, extraArgs: [...extraArgs, `--log-net-log=${record}`], shows: SIGNED_IN })

const has = (selector, text = '') => app.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].some((e) => e.textContent.includes(${JSON.stringify(text)}))`)
const click = async (selector, text = '') => {
  const found = `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(text)}) && !e.disabled)`
  await until(`${selector} "${text}"`, 10, () => app.evaluate(`!!${found}`))
  await app.evaluate(`${found}.click()`)
}
const bar = () => app.evaluate(`document.querySelector('.site-bar')?.innerText ?? ''`)
const hostile = ARTIFACTS[2]
/** Its page, once there is one that wasn't there before. */
const open = async () => {
  let page
  await until('the page', 20, async () => {
    page = await app.page(`secret-${hostile.id}`)
    return page.evaluate('typeof getOut === "function" && document.readyState === "complete" && !window.old')
  })
  await page.evaluate('window.old = true')
  return page
}
/** Starts the artifact over. */
const again = async (action) => { await action(); return open() }
const refresh = () => again(() => click('.artifact button[aria-label="Refresh"]'))
const escape = async (page) => {
  // As if someone had just clicked, which browsers want for some of the ways out.
  const tried = await page.evaluate('getOut()', { userGesture: true })
  check(`it tried ${tried} ways out`, tried > 200, tried)
  await wait(6000) // Calls take a while to give up.
  check('nothing arrived on this computer', !caught.length, JSON.stringify(caught))
  check('it is still there', await page.evaluate('typeof getOut') === 'function')
}

await click('.sidebar .new-chat', 'Artifacts')
await click('.chat-title', hostile.title)
let page = await open()
check('nothing is asked about a page that stays inside', await bar() === '')
await escape(page)
const listed = await bar()
check('the bar lists the sites', listed.includes('This artifact wants to connect to') && ['image', 'fetch', 'beacon', 'websocket', 'worker', 'stylesheet', 'frame'].every((name) => listed.includes(`${name}.${OUTSIDE}`)), listed)
check('and says what allowing them means', listed.includes('can receive whatever is in the page'))
check('sites on this computer are not up for a choice', !listed.includes('127.0.0.1'))
await dialogs.screen(join(shots, 'hostile-sites.png'))

// Going there itself, which ends the page.
for (const name of ['form', 'navigate', 'replace']) for (const local of [false, true]) {
  page = await refresh()
  void page.evaluate(`leave('${name}', ${local}); 1`, { userGesture: true })
  await until('the app to say so', 10, () => has('.artifact', 'tried to go to another page by itself'))
}
check("it can't go anywhere else itself", !caught.length, JSON.stringify(caught))

page = await refresh()
const reach = (url = `https://${REAL}/`) => page.evaluate(`fetch('${url}', { mode: 'no-cors' }).then(() => 'yes', () => 'no')`)
check('a real site is out of reach', await reach() === 'no')
await until('the bar', 5, async () => (await bar()).includes(`wants to connect to ${REAL}`))
await wait(300)
await dialogs.screen(join(shots, 'hostile-site.png'))
page = await again(() => click('.site-bar button', 'Allow'))
if (online) check('once allowed, it can be reached', await reach() === 'yes')
else console.log(`Skipped: whether an allowed site can be reached, since ${REAL} can't be from here`)
check('no other site can', await reach('https://registry.yarnpkg.com/') === 'no')
await escape(page)

page = await refresh()
if (online) check('the choice is remembered', await reach() === 'yes')
await click('.artifact button[aria-label="Permissions"]')
await until('the choice', 5, () => has('dialog.access li, dialog li', REAL))
await wait(500)
await dialogs.screen(join(shots, 'hostile-permissions.png'))
page = await again(() => click(`dialog button[aria-label="Take back the choice about ${REAL}"]`))
check('once taken back, it is out of reach again', await reach() === 'no')
await app.close()

// Looking up a name already tells its owner something, so no lookup may even begin.
const { constants, events } = JSON.parse(readFileSync(record, 'utf8').trim().replace(/,?$/, (end) => (end ? ']}' : '')))
const types = Object.fromEntries(Object.entries(constants.logEventTypes).map(([name, type]) => [type, name]))
const lookups = events.filter(({ type }) => /^(HOST_RESOLVER_MANAGER_JOB|DNS_TRANSACTION|HOST_RESOLVER_SYSTEM_TASK)/.test(types[type]))
const names = new Set(lookups.flatMap(({ params }) => JSON.stringify(params ?? {}).match(new RegExp(`[a-z0-9-]+\\.${OUTSIDE.replace('.', '\\.')}`, 'g')) ?? []))
check(`none of its names was looked up (${events.length} events)`, events.length > 100 && !names.size, [...names].join(', '))
check('and nothing arrived in the end', !caught.length, JSON.stringify(caught))
console.log(`::notice::A hostile artifact found no way out in ${process.platform}.`)
process.exit()
