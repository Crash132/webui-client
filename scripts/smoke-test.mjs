// Starts a built app, checks that its first screen appears, and saves a screenshot.
// Usage: node scripts/smoke-test.mjs <path to app> <screenshot.png> [extra app arguments]
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const [exe, screenshot, ...extra] = process.argv.slice(2)
const port = 9222
const env = { ...process.env, WEBUI_CLIENT_PROFILE: mkdtempSync(join(tmpdir(), 'webui-client-')) }
const app = spawn(exe, [...extra, `--remote-debugging-port=${port}`], { env, stdio: 'ignore' })
app.on('error', (error) => { console.error(error); process.exit(1) })

let socket
let nextId = 0
function send(method, params = {}) {
  const id = ++nextId
  return new Promise((resolve) => {
    socket.addEventListener('message', function listen({ data }) {
      const message = JSON.parse(data)
      if (message.id !== id) return
      socket.removeEventListener('message', listen)
      resolve(message.result)
    })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

let text = ''
try {
  // The portable version unpacks itself first, which can take a while.
  for (const end = Date.now() + 90_000; Date.now() < end && !text.includes('Server address'); await wait(500)) {
    if (!socket) {
      const pages = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => [])
      const page = pages.find((p) => p.type === 'page')
      if (!page) continue
      socket = new WebSocket(page.webSocketDebuggerUrl)
      await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
    }
    const answer = await send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true })
    text = answer?.result?.value ?? ''
  }
  if (!text.includes('Server address')) throw new Error(`The first screen did not appear. Text shown: "${text}"`)
  await wait(500)
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(screenshot, Buffer.from(shot.data, 'base64'))
  console.log(`First screen shown by ${exe}`)
  void send('Browser.close') // The app closes before it can answer.
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await wait(2000)
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(app.pid), '/t', '/f'])
  else app.kill()
  process.exit()
}
