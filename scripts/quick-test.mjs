// Checks the window for a quick question in a built app, and in it the search within a chat and taking a picture of
// the screen. A Mac has its own way to choose a part of the screen, and asks for permission, so that is left out there.
// Usage: node scripts/quick-test.mjs <path to app> <folder for screenshots> [extra app arguments]
import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { launch, newProfile, until } from './lib/launch.mjs'
import { SIGNED_IN, startServer } from './lib/server.mjs'

const [exe, folder, ...extraArgs] = process.argv.slice(2)
const shots = resolve(folder)
const check = (what, ok, more = '') => {
  if (!ok) throw new Error(`Failed: ${what} ${more}`)
  console.log(`OK: ${what}`)
}
process.on('uncaughtException', (error) => {
  // Shows up on the run's page on GitHub.
  console.log(`::error::${String(error.stack ?? error).replace(/\n/g, '%0A')}`)
  process.exit(1)
})

const server = await startServer({ reply: 'Otters **hold hands** while they sleep.\n\nSo otters never drift apart. `otter --help` says more.' })
const profile = newProfile()
let app = await launch(exe, { profile, extraArgs })
await server.signIn(app)
await app.close()
app = await launch(exe, { profile, extraArgs, shows: SIGNED_IN })

/** Starting the app once more only tells the one that runs. */
const ask = () => spawn(exe, [...extraArgs, '--quick-ask'], { env: { ...process.env, WEBUI_CLIENT_PROFILE: profile }, stdio: 'ignore' })
const has = (page, selector) => page.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`)
const click = async (page, selector) => {
  await until(selector, 10, () => has(page, `${selector}:not(:disabled)`))
  await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
}
const key = async (page, name, code, modifiers = 0) => {
  for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers })
}
const enter = (page) => page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
const visible = (page) => page.evaluate(`document.visibilityState === 'visible'`)
const height = (page) => page.evaluate('innerHeight')

ask()
const quick = await app.page('#quick')
await until('its message box', 20, () => has(quick, '.composer textarea'))
await until('it to show', 10, () => visible(quick))
await wait(500)
const small = await height(quick)
check('it is only as tall as its message box', small < 200 && small === await quick.evaluate(`document.querySelector('.quick').offsetHeight`), String(small))
await quick.screenshot(join(shots, 'quick.png'))

await click(quick, '.model-picker > button')
await until('room for the list of models', 5, async () => await height(quick) > 400)
const inside = await quick.evaluate(`(() => { const r = document.querySelector('.models').getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight })()`)
check('the list of models fits in it', inside)
await quick.screenshot(join(shots, 'quick-models.png'))
await key(quick, 'Escape', 27)
await until('it to shrink again', 5, async () => await height(quick) === small)
check('Escape closes only the list', await visible(quick))

if (process.platform !== 'darwin') {
  await click(quick, '[aria-label="Capture the screen"]')
  const overlay = await app.page('capture.html')
  await until('the picture of the screen', 20, async () => await visible(overlay) && overlay.evaluate('innerWidth > 300'))
  await wait(500)
  for (const [type, x, y] of [['mousePressed', 100, 100], ['mouseMoved', 200, 150], ['mouseMoved', 300, 220]]) {
    await overlay.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1 })
  }
  await overlay.screenshot(join(shots, 'capture.png'))
  const scale = await overlay.evaluate('devicePixelRatio')
  void overlay.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 300, y: 220, button: 'left', clickCount: 1 })
  await until('the picture in the message', 10, () => has(quick, '.composer .picture img'))
  const size = await quick.evaluate(`(async () => { const i = document.querySelector('.composer .picture img'); await i.decode(); return [i.naturalWidth, i.naturalHeight] })()`)
  check('a part of the screen is attached', Math.abs(size[0] - 200 * scale) < 3 && Math.abs(size[1] - 120 * scale) < 3, JSON.stringify([size, scale]))
  await until('the window to come back', 5, () => visible(quick))
  await quick.screenshot(join(shots, 'quick-picture.png'))
}

await quick.evaluate(`document.querySelector('.composer textarea').focus()`)
await quick.send('Input.insertText', { text: 'What do otters do at night?' })
await enter(quick)
await until('the reply', 15, async () => (await quick.evaluate('document.body.innerText')).includes('otter --help'))
await until('room for it', 5, async () => await height(quick) > 400)
if (process.platform !== 'darwin') {
  const { content } = server.calls.find(({ asked }) => asked?.stream).asked.messages.at(-1)
  check('the model gets the picture', Array.isArray(content) && content.some((part) => part.type === 'image_url'), JSON.stringify(content).slice(0, 300))
}

await key(quick, 'f', 70, process.platform === 'darwin' ? 4 : 2)
await until('the search', 5, () => has(quick, '.find input'))
await quick.send('Input.insertText', { text: 'otter' })
const found = () => quick.evaluate(`document.querySelector('.find [role=status]')?.textContent`)
await until('the matches', 5, async () => await found() === '1 of 4')
await enter(quick)
await until('the next one', 5, async () => await found() === '2 of 4')
check('the matches are marked', await quick.evaluate(`CSS.highlights.get('find').size === 3 && [...CSS.highlights.get('find-current')][0].startContainer.data.startsWith('Otters')`))
await quick.screenshot(join(shots, 'quick-find.png'))
await key(quick, 'Escape', 27)
await until('the search to go', 5, async () => !(await has(quick, '.find')))
check('Escape closes only the search', await visible(quick))

await key(quick, 'Escape', 27)
await until('it to be put away', 5, async () => !(await visible(quick)))
ask()
await until('it to come back', 15, () => visible(quick))
check('it still has the chat', await has(quick, '.answer'))

await click(quick, '[aria-label="Open in the main window"]')
await until('the chat in the main window', 15, async () => (await app.evaluate('document.body.innerText')).includes('otter --help'))
await until('it to be put away', 5, async () => !(await visible(quick)))
check('the chat goes on in the main window', !(await has(quick, '.answer')))
await app.screenshot(join(shots, 'quick-moved.png'))

ask()
await until('it to come back', 15, () => visible(quick))
const write = async (text) => {
  await quick.evaluate(`document.querySelector('.composer textarea').focus()`)
  await quick.send('Input.insertText', { text })
}
await write('And by day?')
await enter(quick)
await until('the second reply', 15, async () => (await quick.evaluate('document.body.innerText')).includes('otter --help'))
await write('Not sent yet')
await until('the chat to be saved', 10, () => has(quick, '[aria-label="Open in the main window"]:not(:disabled)'))
await click(quick, '[aria-label="New question"]')
await until('an empty chat', 5, async () => !(await has(quick, '.answer')))
check('the main window stays as it is', (await app.evaluate('document.body.innerText')).includes('What do otters do at night?') && await visible(quick))
// The newest one is at the top once the list has it.
await until('the chat in the list', 10, () => app.evaluate(`document.querySelectorAll('.chat-title').length === 2`))
await app.evaluate(`document.querySelector('.chat-title').click()`)
await until('the unsent message in its chat', 10, () => app.evaluate(`document.body.innerText.includes('And by day?') && document.querySelector('.composer textarea').value === 'Not sent yet'`))
check('an unsent message waits in its chat in the main window', true)
await app.close()
process.exit(0)
