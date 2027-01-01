import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { connect as dial } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

/** Calls `check` until it returns something, and fails after `seconds`. */
export async function until(what, seconds, check) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(500)) {
    // An app that hangs never answers.
    const value = await Promise.race([check(), wait(end - Date.now())])
    if (value) return value
  }
  throw new Error(`Gave up after ${seconds} seconds waiting for ${what}`)
}

const port = 9222

/** Whether anything still holds the port. */
const portInUse = () => new Promise((resolve) => {
  const socket = dial(port, '127.0.0.1', () => { socket.destroy(); resolve(true) })
  socket.on('error', () => resolve(false))
})

/** What started lately, and what holds the port, for when an app that was closed isn't quite gone. */
const leftovers = () => process.platform !== 'win32' ? '' : spawnSync('powershell', ['-NoProfile', '-Command', `
  Get-NetTCPConnection -LocalPort ${port} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.State) held by $($_.OwningProcess)" }
  Get-CimInstance Win32_Process | Where-Object { $_.CreationDate -gt (Get-Date).AddMinutes(-5) } | ForEach-Object { "$($_.ProcessId) from $($_.ParentProcessId): $($_.Name) $($_.CommandLine)" }`], { encoding: 'utf8' }).stdout

export const newProfile = () => mkdtempSync(join(tmpdir(), 'yavlo-'))

/** Talks to one of the app's pages. */
async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let nextId = 0
  // A page that goes away never answers.
  const gone = new Promise((resolve) => { socket.onclose = () => resolve() })
  const send = (method, params = {}) => Promise.race([gone, new Promise((resolve) => {
    const id = ++nextId
    socket.addEventListener('message', function listen({ data }) {
      const message = JSON.parse(data)
      if (message.id !== id) return
      socket.removeEventListener('message', listen)
      resolve(message.result)
    })
    socket.send(JSON.stringify({ id, method, params }))
  })])
  /** `userGesture` lets the page do what browsers allow only right after a click. */
  const evaluate = async (expression, { userGesture = false } = {}) =>
    (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture }))?.result?.value
  const screenshot = async (file) => {
    await wait(500)
    writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  }
  return { send, evaluate, screenshot }
}

/**
 * Starts a built app, and waits until `shows` is on its first screen. It gets an empty profile of its own,
 * unless it is given one from an earlier start, or null for the one that people use.
 */
export async function launch(exe, { extraArgs = [], profile = newProfile(), shows = 'Server address', stdio = 'ignore' } = {}) {
  const env = { ...process.env, ...(profile && { WEBUI_CLIENT_PROFILE: profile }) }
  const app = spawn(exe, [...extraArgs, `--remote-debugging-port=${port}`], { env, stdio, detached: true })
  app.on('error', (error) => { console.error(error); process.exit(1) })

  // The portable version unpacks itself first, which can take a while.
  const page = await until('the window', 90, async () => {
    const pages = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => [])
    return pages.find((p) => p.type === 'page')
  })
  const { send, evaluate, screenshot } = await connect(page)

  await until(`the screen with "${shows}"`, 30, async () => (await evaluate('document.body.innerText'))?.includes(shows))
  return {
    evaluate, screenshot,
    /** Another page of the app, once it is there: the first one whose address has `part` in it. */
    async page(part) {
      return until(`the page ${part}`, 20, async () => {
        const found = (await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json())).find((p) => p.url.includes(part))
        // It may just be making way for another one.
        return found && connect(found).catch(() => null)
      })
    },
    async close() {
      void send('Browser.close') // The app closes before it can answer.
      await wait(2000)
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(app.pid), '/t', '/f'])
      else app.kill()
      await until('the app to close', 20, () => app.exitCode !== null || app.signalCode !== null)
      // Something of it that stays behind would be in the way of the next start, and of updates.
      await until('all of the app to be gone', 20, async () => !(await portInUse())).catch((error) => {
        throw new Error(`${error.message}. There are:\n${leftovers()}`)
      })
    }
  }
}
