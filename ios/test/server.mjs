import { createServer } from 'node:http'
import { Server } from 'socket.io'
import { startServer } from '../../scripts/lib/server.mjs'
import { FakeServer } from '../../test/lib/server.ts'

/**
 * Stands in for Open WebUI while the tests in ios/YavloUITests run. It prints two addresses: that of an old server,
 * which takes an API key, and that of a new one without accounts.
 */

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/**
 * The server of the desktop app's tests, over HTTP. It answers word by word. Asked to wait, it does so until /finish is
 * requested. Then it breaks every live connection, and takes no new one until the reply is finished.
 */
export async function startNewServer() {
  const fake = new FakeServer()
  fake.instant = false
  fake.config.features = { auth: false }
  let isOpen = true, waiting
  const http = createServer(async (request, response) => {
    const send = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    let text = ''
    for await (const part of request) text += part
    if (request.url === '/finish') {
      while (!waiting) await pause(100)
      isOpen = false
      live.disconnectSockets(true)
      await waiting()
      waiting = undefined
      isOpen = true
      return send(200, {})
    }
    if (request.url === '/api/v1/auths/signin') return send(200, { token: 'secret' })
    if (request.url !== '/api/config' && request.headers.authorization !== 'Bearer secret') return send(401, { detail: 'Not signed in' })
    const body = text ? JSON.parse(text) : undefined
    const answer = await fake.request(request.method, request.url, body)
    send(answer.ok ? 200 : answer.status, answer.ok ? answer.data : { detail: answer.message })
    if (answer.ok && request.url === '/api/chat/completions') {
      const reply = () => write(answer.data.chat_id, body)
      if (body.user_message.content.startsWith('Wait')) waiting = reply
      else void reply()
    }
  })

  const live = new Server(http, { path: '/ws/socket.io', transports: ['polling'], allowRequest: (_, decide) => decide(null, isOpen) })
  live.on('connection', (socket) => {
    socket.on('user-join', ({ auth }, answer) => answer(auth.token === 'secret' ? { id: 'me', name: 'Me' } : null))
  })
  fake.emit = ({ events }) => { for (const event of events) live.emit('events', event) }

  async function write(chat_id, { id: message_id, user_message: { content } }) {
    const words = `You said: ${content}. That is all.`.split(/(?<= )/)
    for (const [index, delta] of words.entries()) {
      await pause(100)
      fake.emit({ events: [{ chat_id, message_id, data: { type: 'response:completion', data: { type: 'response.output_text.delta', item_id: 'text', output_index: 0, delta, sequence: index + 1 } } }] })
    }
    fake.finish(chat_id, message_id, { content: words.join('') })
  }

  await new Promise((resolve) => { http.listen(0, '127.0.0.1', resolve) })
  return { url: `http://127.0.0.1:${http.address().port}`, fake, live, close: () => live.close() }
}

if (import.meta.main) console.log((await startServer()).url, (await startNewServer()).url)
