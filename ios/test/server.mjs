import { createServer } from 'node:http'
import { Server } from 'socket.io'
import { startServer } from '../../scripts/lib/server.mjs'
import { FakeServer } from '../../test/lib/server.ts'

/**
 * Stands in for Open WebUI while the tests in ios/YavloUITests run. It prints two addresses: that of an old server,
 * which takes an API key, and that of a new one without accounts.
 */

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/** The server of the desktop app's tests, over HTTP. It answers word by word, and keeps whoever asks it to waiting. */
export async function startNewServer(patience = 50_000) {
  const fake = new FakeServer()
  fake.instant = false
  fake.config.features = { auth: false }
  const http = createServer(async (request, response) => {
    const send = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    let text = ''
    for await (const part of request) text += part
    if (request.url === '/api/v1/auths/signin') return send(200, { token: 'secret' })
    if (request.url !== '/api/config' && request.headers.authorization !== 'Bearer secret') return send(401, { detail: 'Not signed in' })
    const body = text ? JSON.parse(text) : undefined
    const answer = await fake.request(request.method, request.url, body)
    send(answer.ok ? 200 : answer.status, answer.ok ? answer.data : { detail: answer.message })
    if (answer.ok && request.url === '/api/chat/completions') void write(answer.data.chat_id, body)
  })

  const live = new Server(http, { path: '/ws/socket.io', transports: ['polling'] })
  const say = (...what) => { if (process.env.LOUD) console.error(new Date().toISOString(), ...what) }
  live.on('connection', (socket) => {
    say('connected', socket.id)
    socket.on('disconnect', (reason) => say('gone', socket.id, reason))
    socket.on('user-join', ({ auth }, answer) => answer(auth.token === 'secret' ? { id: 'me', name: 'Me' } : null))
  })
  fake.emit = ({ events }) => { for (const event of events) live.emit('events', event) }

  async function write(chat_id, { id: message_id, user_message: { content } }) {
    if (content.startsWith('Wait')) await pause(patience)
    const words = `You said: ${content}. That is all.`.split(/(?<= )/)
    for (const [index, delta] of words.entries()) {
      await pause(100)
      fake.emit({ events: [{ chat_id, message_id, data: { type: 'response:completion', data: { type: 'response.output_text.delta', item_id: 'text', output_index: 0, delta, sequence: index + 1 } } }] })
    }
    say('finished', content)
    fake.finish(chat_id, message_id, { content: words.join('') })
  }

  await new Promise((resolve) => { http.listen(0, '127.0.0.1', resolve) })
  return { url: `http://127.0.0.1:${http.address().port}`, fake, live, close: () => live.close() }
}

if (import.meta.main) console.log((await startServer()).url, (await startNewServer()).url)
