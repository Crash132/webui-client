import { execFileSync } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, request as ask } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { createServer as createPort } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Server } from 'socket.io'
import { startServer } from '../../scripts/lib/server.mjs'
import { FakeServer } from '../../test/lib/server.ts'

/**
 * Stands in for Open WebUI while the tests in ios/YavloUITests run. It prints the address of each server that they use:
 * an old one, which takes an API key; a new one without accounts; the old one behind a certificate that nobody knows;
 * a new one where people sign in with the browser; one with artifacts; and a page that says what the worst of those has
 * managed to reach.
 */

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/** How wide and high a picture is. A PNG says so at its start, a JPEG in its first part with a number from C0 to C2. */
function sizeOf(picture) {
  if (picture.toString('latin1', 1, 4) === 'PNG') return [picture.readUInt32BE(16), picture.readUInt32BE(20)]
  let at = 2
  while (picture[at + 1] < 0xc0 || picture[at + 1] > 0xc2) at += 2 + picture.readUInt16BE(at + 2)
  return [picture.readUInt16BE(at + 7), picture.readUInt16BE(at + 5)]
}

/**
 * The server of the desktop app's tests, over HTTP. It answers word by word, and says how large the pictures are that came
 * along. Asked to wait, it does so until /finish is requested. Then it breaks every live connection, and takes no new one
 * until the reply is finished. This returns once the app is connected again. With /finish/unseen nobody reaches it at all
 * from then on until /return, as if the network was gone. So it is after /leave, too.
 */
export async function startNewServer({ accounts = false } = {}) {
  const fake = new FakeServer()
  fake.instant = false
  fake.config.features = accounts ? { auth: true, auth_sessions: true } : { auth: false }
  const pictures = []
  let isOpen = true, isGone = false, waiting, signIn
  const http = createServer(async (request, response) => {
    const send = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    const bytes = Buffer.concat(await Array.fromAsync(request))
    if (request.url.startsWith('/finish')) {
      while (!waiting) await pause(100)
      isOpen = false
      isGone = request.url.endsWith('unseen')
      live.disconnectSockets(true)
      await waiting()
      waiting = undefined
      isOpen = true
      if (!isGone) await once(live, 'connection')
      return send(200, {})
    }
    if (['/leave', '/return'].includes(request.url)) {
      isGone = request.url === '/leave'
      if (isGone) live.disconnectSockets(true)
      return send(200, {})
    }
    if (isGone) return response.destroy()
    if (request.url === '/api/v1/auths/signin') return send(200, { token: 'secret' })
    if (request.url === '/api/v1/auths/sessions/requests') {
      signIn = JSON.parse(bytes)
      return send(200, { session_id: 'one' })
    }
    // Its sign-in page, for someone who has already signed in there.
    if (request.url === '/auth/sessions/one') return response.writeHead(302, { location: `${signIn.redirect_uri}?code=once&state=${signIn.state}` }).end()
    if (request.url === '/api/v1/auths/sessions/exchange') {
      if (JSON.parse(bytes).code !== 'once') return send(403, { detail: 'Wrong code' })
      return send(200, { token: 'secret', refresh_token: 'again', expires_at: Date.now() / 1000 + 3600 })
    }
    if (request.url !== '/api/config' && request.headers.authorization !== 'Bearer secret') return send(401, { detail: 'Not signed in' })
    if (request.method === 'POST' && request.url.startsWith('/api/v1/files/')) {
      const start = bytes.indexOf('\r\n\r\n') + 4
      const [, type] = /Content-Type: (\S+)/.exec(bytes.toString('latin1', 0, start))
      return send(200, { id: String(pictures.push({ type, picture: bytes.subarray(start, bytes.lastIndexOf('\r\n--')) }) - 1) })
    }
    const wanted = pictures[/^\/api\/v1\/files\/(\d+)\/content/.exec(request.url)?.[1]]
    if (wanted) return response.writeHead(200, { 'content-type': wanted.type }).end(wanted.picture)
    const body = bytes.length ? JSON.parse(bytes) : undefined
    const answer = await fake.request(request.method, request.url, body)
    send(answer.ok ? 200 : answer.status, answer.ok ? answer.data : { detail: answer.message })
    if (answer.ok && request.url === '/api/chat/completions') {
      const reply = () => write(answer.data.chat_id, body)
      if (body.user_message.content.startsWith('Wait')) waiting = reply
      else void reply()
    }
  })

  const live = new Server(http, { path: '/ws/socket.io', transports: ['polling'], allowRequest: (_, decide) => decide(null, isOpen && !isGone) })
  live.on('connection', (socket) => {
    socket.on('user-join', ({ auth }, answer) => answer(auth.token === 'secret' ? { id: 'me', name: 'Me' } : null))
  })
  fake.emit = ({ events }) => { for (const event of events) live.emit('events', event) }

  async function write(chat_id, { id: message_id, user_message: { content, files = [] } }) {
    const sizes = files.map(({ id }) => sizeOf(pictures[id].picture).join(' × ')).join(' and ')
    const words = `You said: ${content}${sizes && `, with ${sizes}`}. That is all.`.split(/(?<= )/)
    for (const [index, delta] of words.entries()) {
      await pause(100)
      fake.emit({ events: [{ chat_id, message_id, data: { type: 'response:completion', data: { type: 'response.output_text.delta', item_id: 'text', output_index: 0, delta, sequence: index + 1 } } }] })
    }
    fake.finish(chat_id, message_id, { content: words.join('') })
  }

  await new Promise((resolve) => { http.listen(0, '127.0.0.1', resolve) })
  return { url: `http://127.0.0.1:${http.address().port}`, fake, live, close: () => live.close() }
}

/** An older server behind a certificate that it made itself. Its sign-in page signs in whoever opens it. */
export async function startSecretServer() {
  const folder = mkdtempSync(join(tmpdir(), 'yavlo-'))
  const [key, cert] = ['key', 'cert'].map((name) => join(folder, name))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '30', '-subj', '/O=Yavlo tests/CN=Home server'], { stdio: 'ignore' })
  const old = await startServer()
  const server = createSecureServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => {
    if (request.url === '/auth') return response.writeHead(200, { 'content-type': 'text/html' }).end("<h1>Sign in</h1><script>localStorage.token = 'sk-test-key'</script>")
    const next = ask(old.url + request.url, { method: request.method, headers: request.headers }, (answer) => {
      response.writeHead(answer.statusCode, answer.headers)
      answer.pipe(response)
    })
    request.pipe(next)
  })
  rmSync(folder, { recursive: true })
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return { url: `https://127.0.0.1:${server.address().port}`, close: () => { server.close(); old.close() } }
}

/** Notices whoever connects to it or calls it. It stands for anything on someone's own network, which no artifact may reach. */
export async function setTrap() {
  const caught = []
  const trap = createPort((socket) => {
    caught.push('a connection')
    socket.on('error', () => {})
    socket.once('data', (data) => { caught.push(data.toString('latin1').slice(0, 80)); socket.destroy() })
  }).listen(0, '127.0.0.1')
  await once(trap, 'listening')
  const { port } = trap.address()
  const calls = createSocket('udp4').on('message', () => caught.push('a call')).bind(port, '127.0.0.1')
  const report = createServer((_, response) => response.end(caught.join('\n'))).listen(0, '127.0.0.1')
  await Promise.all([once(calls, 'listening'), once(report, 'listening')])
  return { trap: `http://127.0.0.1:${port}`, url: `http://127.0.0.1:${report.address().port}`, close: () => [trap, calls, report].forEach((one) => one.close()) }
}

if (import.meta.main) {
  const trap = await setTrap()
  const servers = [startServer(), startNewServer(), startSecretServer(), startNewServer({ accounts: true }), startServer({ artifacts: true, trap: trap.trap }), trap]
  console.log((await Promise.all(servers)).map(({ url }) => url).join(' '))
}
