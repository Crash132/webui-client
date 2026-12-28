import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

/** Calls `check` until it returns something, and fails after `seconds`. */
export async function until(what, seconds, check) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(500)) {
    const value = await check()
    if (value) return value
  }
  throw new Error(`Gave up after ${seconds} seconds waiting for ${what}`)
}

/** Starts a built app with its own empty profile, and waits until its first screen shows. */
export async function launch(exe, extraArgs = []) {
  const port = 9222
  const env = { ...process.env, WEBUI_CLIENT_PROFILE: mkdtempSync(join(tmpdir(), 'webui-client-')) }
  const app = spawn(exe, [...extraArgs, `--remote-debugging-port=${port}`], { env, stdio: 'ignore', detached: true })
  app.on('error', (error) => { console.error(error); process.exit(1) })

  // The portable version unpacks itself first, which can take a while.
  const page = await until('the window', 90, async () => {
    const pages = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => [])
    return pages.find((p) => p.type === 'page')
  })
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let nextId = 0
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++nextId
    socket.addEventListener('message', function listen({ data }) {
      const message = JSON.parse(data)
      if (message.id !== id) return
      socket.removeEventListener('message', listen)
      resolve(message.result)
    })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) =>
    (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value

  await until('the first screen', 30, async () => (await evaluate('document.body.innerText'))?.includes('Server address'))
  return {
    evaluate,
    async screenshot(file) {
      await wait(500)
      writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    },
    async close() {
      void send('Browser.close') // The app closes before it can answer.
      await wait(2000)
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(app.pid), '/t', '/f'])
      else app.kill()
    }
  }
}
