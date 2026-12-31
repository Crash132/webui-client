// Checks artifacts in a built app: that their pages are shut in, that they work, and that printing them prints only
// them. Uses the system's own print and save dialogs.
// Usage: node scripts/artifact-test.mjs <path to app> <folder for screenshots and PDFs> [extra app arguments]
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createCanvas } from '@napi-rs/canvas'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { ARTIFACTS, ROWS } from './lib/artifacts.mjs'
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
  await dialogs.screen(join(shots, 'artifact-failure.png')).catch(() => {})
  process.exit(1)
})

const server = await startServer({ artifacts: true })
const profile = newProfile()
let app = await launch(exe, { profile, extraArgs })
await server.signIn(app)
await app.close()
app = await launch(exe, { profile, extraArgs, shows: SIGNED_IN })

const [list, calendar] = ARTIFACTS
const has = (selector, text = '') => app.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].some((e) => e.textContent.includes(${JSON.stringify(text)}))`)
const click = async (selector, text = '') => {
  await until(`${selector} "${text}"`, 10, () => has(selector, text))
  await app.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(text)})).click()`)
}
/** The page of an artifact, once it can talk to the app. */
const open = async ({ id }) => {
  const page = await app.page(`secret-${id}`)
  await until('the page to reach the app', 10, () => page.evaluate(`Promise.race([openwebui.get('ticked').then(() => true), new Promise((r) => setTimeout(r, 400))])`))
  return page
}

// An old chat has a card, and opening that chat alone opens nothing.
await click('.chat-title', 'Make me a packing list')
await until('the card', 10, () => has('.artifact-card', list.title))
check('an old chat shows a card and keeps the panel closed', !(await has('.artifact')))
await click('.artifact-card', list.title)
let page = await open(list)
await wait(500)
await dialogs.screen(join(shots, 'artifact.png'))

const shutIn = await page.evaluate(`(async () => {
  const no = async (run) => { try { return await run() ? 'yes' : 'no' } catch { return 'no' } }
  return {
    node: typeof require + typeof process + typeof module, bridge: typeof window.app, origin: String(origin),
    parent: await no(() => parent.document), top: await no(() => top.document), storage: await no(() => localStorage),
    cookies: await no(() => document.cookie), file: await no(() => fetch('file:///etc/hosts').then(() => true)),
    popup: await no(() => window.open('https://example.com/unasked')), camera: await no(() => navigator.mediaDevices.getUserMedia({ video: true })),
    notifications: typeof Notification === 'undefined' ? 'no' : (await Notification.requestPermission()) === 'granted' ? 'yes' : 'no'
  }
})()`)
check('its page is shut in', JSON.stringify(shutIn) === JSON.stringify({
  node: 'undefinedundefinedundefined', bridge: 'undefined', origin: 'null', parent: 'no', top: 'no', storage: 'no', cookies: 'no', file: 'no',
  popup: 'no', camera: 'no', notifications: 'no'
}), JSON.stringify(shutIn))
/** A real click, which is what lets an artifact open a link. */
const press = async (id) => {
  const [x, y] = await page.evaluate(`(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)
  for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
}
for (const [id, address] of [['link', 'https://example.com/here?a=1'], ['blank', 'https://example.com/there']]) {
  await press(id)
  await until('the question about the link', 10, () => has('dialog', address))
  await wait(800)
  await dialogs.screen(join(shots, 'artifact-link.png'))
  await click('dialog .button', 'Cancel')
  await until('the question to go', 5, async () => !(await has('dialog')))
}
check('a link asks first, and the page stays', await page.evaluate('location.pathname') === `/api/v1/artifacts/view/secret-${list.id}/`)
await page.evaluate('location.reload(); 1')
await wait(500)
page = await open(list)
check('it can load itself again', true)
void page.evaluate(`location.href = 'https://example.com/unasked'; 1`)
await until('the app to say so', 10, () => has('.artifact', 'tried to go to another page by itself'))
check("it can't go elsewhere without a click", !(await has('dialog')))
await click('.artifact button[aria-label="Refresh"]')
await wait(1000)
page = await open(list)
check("none of the app's sign-in came along", !server.calls.some((call) => call.leaked))

await page.evaluate(`openwebui.set('ticked', 3)`)
check('it can save data', server.saved.get(list.id).ticked === 3)
await click('.artifact button[aria-label="Refresh"]')
await wait(1000)
page = await open(list)
check('the data is there again after Refresh', await page.evaluate(`openwebui.get('ticked')`) === 3)
await app.evaluate(`window.app.setSettings({ theme: 'dark' }).then(() => 1)`)
await until('dark', 5, async () => await page.evaluate('document.documentElement.dataset.theme') === 'dark')
await wait(500)
await dialogs.screen(join(shots, 'artifact-dark.png'))

/** What a PDF says, and how many pages it has. */
async function read(file) {
  await until(`the file ${file}`, 30, () => existsSync(file) && readFileSync(file).includes('%%EOF')).catch(async (error) => {
    throw new Error(`${error.message}. The app says: ${await app.evaluate(`document.querySelector('.toast-area')?.innerText`)}`)
  })
  const pdf = await getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0 }).promise
  let text = ''
  for (let i = 1; i <= pdf.numPages; i++) text += (await (await pdf.getPage(i)).getTextContent()).items.map((item) => item.str).join(' ')
  return { text: text.replace(/\s+/g, ' ').trim(), pages: pdf.numPages, pdf }
}
/** The lines printed in a PDF, by looking at its pages, and how much of the paper's width they take up. */
async function look(pdf) {
  let lines = 0
  let widest = 0
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    const viewport = page.getViewport({ scale: 2 })
    const [width, height] = [Math.ceil(viewport.width), Math.ceil(viewport.height)]
    const canvas = createCanvas(width, height)
    await page.render({ canvas, viewport }).promise
    const { data } = canvas.getContext('2d').getImageData(0, 0, width, height)
    let above = false
    for (let y = 0; y < height; y++) {
      let right = 0
      for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 1] < 128) right = x
      if (right && !above) lines++
      above = right > 0
      widest = Math.max(widest, right / width)
    }
  }
  return { lines, widest }
}
const onlyArtifact = async (what, file) => {
  const { text, pages, pdf } = await read(file)
  // Its title and rows, each on a line of its own. The app around it would add lines, and wider ones.
  const { lines, widest } = await look(pdf)
  check(`${what}: looks like the artifact alone (${lines} lines on ${pages} pages)`, pages > 1 && lines === ROWS + 1 && widest < 0.6, JSON.stringify({ lines, widest, pages }))
  // What Windows and macOS print to a PDF themselves has no text to read, only shapes.
  if (!text && what !== 'Save as PDF' && process.platform !== 'linux') return
  const rows = Array.from({ length: ROWS }, (_, i) => i + 1).filter((i) => !text.includes(`Item ${i} on the list`))
  check(`${what}: all of it, on ${pages} pages`, pages > 1 && !rows.length && text.includes(list.title), JSON.stringify({ pages, rows, text: text.slice(0, 300) }))
  check(`${what}: nothing of the app around it`, !/Test User|New chat|Tick things off/.test(text), text)
}

const pdf = (name) => join(shots, `${name}.pdf`)
await click('.print > button')
await click('.print .panel button', 'Save as PDF')
await dialogs.save(pdf('artifact-saved'), () => dialogs.screen(join(shots, 'artifact-save.png')))
await until('the app to say so', 10, () => has('.toast-area', 'Saved as PDF.'))
await onlyArtifact('Save as PDF', pdf('artifact-saved'))

void page.evaluate(`document.getElementById('print').click()`)
await dialogs.print(pdf('artifact-page-button'), () => dialogs.screen(join(shots, 'artifact-print.png')))
await onlyArtifact("The page's own print button", pdf('artifact-page-button'))
await until('the page to be dark again', 10, async () => await page.evaluate('document.documentElement.dataset.theme') === 'dark')

await click('.print > button')
await click('.print .panel button', 'Print…')
await dialogs.print(pdf('artifact-panel-button'))
await onlyArtifact('Print in the panel', pdf('artifact-panel-button'))

// One with tools, from the list in the sidebar.
await click('.sidebar .new-chat', 'Artifacts')
await click('.chat-title', calendar.title)
page = await open(calendar)
await until('its chat', 10, () => has('main .question', 'Plan the team trip'))
check('the chat that made it opens beside it', await has('.artifact h2', calendar.title))
check('one with tools reaches nothing but its own files', await page.evaluate(`fetch('${server.url}/api/config').then(() => 'yes', () => 'no')`) === 'no')
const call = (name) => page.evaluate(`window.answer = null; openwebui.call('${name}', { to: 'a@example.com' }).then((a) => (answer = JSON.stringify(a)), (e) => (answer = e.message)); 1`)
const answered = () => until('an answer', 10, () => page.evaluate('answer'))
await call('gmail.send_email')
await until('the question', 10, () => has('dialog', 'Let this artifact use your tools?'))
await wait(800)
await dialogs.screen(join(shots, 'artifact-tools.png'))
check('nothing is called before the answer', !server.calls.some((c) => c.action === 'call'))
await click('dialog .primary', 'Allow')
await until('the question about this call', 10, () => has('dialog', 'gmail.send_email?') )
await wait(800)
await click('dialog .button', "Don't allow")
check('a call that was turned down fails', await answered() === 'Tool call cancelled')
check('and never happens', !server.calls.some((c) => c.action === 'call'))
await call('gmail.send_email')
await until('the question about the next call', 10, () => has('dialog', 'gmail.send_email?'))
await wait(800)
await click('dialog .primary', 'Allow')
check('one that was allowed gets its answer', await answered() === '{"answered":"gmail.send_email"}')

/** Whether buttons keep clear of the window's own, which are on the left on a Mac. */
const buttonsClear = (buttons = '.artifact .top button') => app.evaluate(`(() => {
  const { left, right } = navigator.windowControlsOverlay.getTitlebarAreaRect()
  return [...document.querySelectorAll(${JSON.stringify(buttons)})].every((b) => { const r = b.getBoundingClientRect(); return r.left >= left && r.right <= right && r.width > 0 })
})()`)
check("the panel's buttons are clear of the window's own", await buttonsClear())
await app.evaluate('resizeTo(520, 760)')
await until('the panel to cover the chat', 10, () => has('.workspace.covered .artifact .back', 'Back to chat'))
await app.evaluate(`document.querySelector('.sidebar [aria-label="Hide sidebar"]')?.click()`)
await wait(500)
await dialogs.screen(join(shots, 'artifact-narrow.png'))
check('also when it covers the chat', await buttonsClear())
await click('.artifact .back')
await until('the panel to close', 5, async () => !(await has('.artifact')))
await app.evaluate('resizeTo(1200, 800)')
await until('the wide window', 10, () => app.evaluate(`!document.querySelector('.workspace.covered')`))

// The button at the top of a chat.
const button = '.chat [aria-label*="in this chat"], main [aria-label*="in this chat"]'
if (!(await has('.sidebar'))) await click('[aria-label="Show sidebar"]')
await click('.chat-title', 'Plan the team trip')
await until('the button with a count', 10, () => has(button, '2'))
check("the button at the top is clear of the window's own", await buttonsClear(button))
await dialogs.screen(join(shots, 'artifact-button.png'))
await click(button)
await click('.artifact-list .artifact-card', calendar.title)
await open(calendar)
await click('.all-artifacts', 'All 2 artifacts in this chat')
await until('the list again', 5, () => has('.artifact-list .artifact-card', list.title))
await wait(500)
await dialogs.screen(join(shots, 'artifact-list.png'))
await click(button)
await until('the list to close', 5, async () => !(await has('.artifact')))
await click('.chat-title', 'Make me a packing list')
await until('the button without a count', 10, async () => await app.evaluate(`document.querySelector('main [aria-label="Artifact in this chat"]')?.textContent`) === '')
await click(button)
await open(list)
check('it opens the only artifact at once, and a list of several', await has('.artifact h2', list.title))
await app.close()
console.log(`::notice::Artifacts work in ${process.platform}: shut in, saved data, tools, and all three ways to print.`)
process.exit()
