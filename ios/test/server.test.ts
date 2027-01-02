import assert from 'node:assert/strict'
import { createSocket } from 'node:dgram'
import { get } from 'node:https'
import test, { type TestContext } from 'node:test'
import { io } from 'socket.io-client'
import { formAround } from '../../src/shared/form.ts'
// @ts-expect-error It has no types.
import { setTrap, startNewServer, startSecretServer } from './server.mjs'

async function connect(t: TestContext) {
  const { url, close } = await startNewServer()
  const socket = io(url, { path: '/ws/socket.io', transports: ['polling'], reconnectionDelay: 100 })
  t.after(() => { socket.close(); close() })
  const ask = async (method: string, path: string, body?: object): Promise<any> =>
    (await fetch(url + path, { method, headers: { authorization: 'Bearer secret' }, body: body && JSON.stringify(body) })).json()
  return {
    url, socket,
    next: (event: string) => new Promise<void>((resolve) => { socket.once(event, () => resolve()) }),
    send: async (content: string, files: object[] = []): Promise<string> => (await ask('POST', '/api/chat/completions', {
      id: 'reply', model: 'plain', parent_id: null, params: {}, user_message: { id: 'question', content, files, models: ['plain'] }
    })).chat_id,
    saved: async (chatId: string): Promise<string> => (await ask('GET', `/api/v1/chats/${chatId}`)).chat.history.messages.reply.content
  }
}

test('the new server writes a reply word by word, and keeps it', async (t) => {
  const { socket, send, saved } = await connect(t)
  assert.equal((await socket.emitWithAck('user-join', { auth: { token: 'secret' } })).id, 'me')
  let text = ''
  const ended = new Promise<void>((resolve) => socket.on('events', ({ data: { data } }) => {
    text += data.delta ?? ''
    if (data.done) resolve()
  }))
  const chatId = await send('Hi')
  await ended
  assert.equal(text, 'You said: Hi. That is all.')
  assert.equal(await saved(chatId), text)
})

test('asked to wait, it finishes the reply once told to, out of reach of everyone', async (t) => {
  const { url, socket, next, send, saved } = await connect(t)
  await next('connect')
  const gone = next('disconnect')
  const chatId = await send('Wait')
  const finished = fetch(url + '/finish')
  await gone
  assert.equal(await saved(chatId), '')
  const back = next('connect')
  socket.connect()
  await back
  assert.equal(await saved(chatId), 'You said: Wait. That is all.')
  assert.equal((await finished).status, 200)
})

test('it can also finish it without anyone noticing', async (t) => {
  const { url, socket, next, send, saved } = await connect(t)
  await next('connect')
  const chatId = await send('Wait')
  await fetch(url + '/finish/unseen')
  await assert.rejects(saved(chatId))
  const back = next('connect')
  socket.connect()
  await fetch(url + '/return')
  await back
  assert.equal(await saved(chatId), 'You said: Wait. That is all.')
  await fetch(url + '/leave')
  await assert.rejects(saved(chatId))
})

test('it gives back a picture that it got, and says how large it is', async (t) => {
  const { url, send, saved, next } = await connect(t)
  await next('connect')
  const headers = { authorization: 'Bearer secret' }
  const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAAAAAC4HznGAAAAC0lEQVR42mNggAAAAAgAAST8BHIAAAAASUVORK5CYII=', 'base64')
  const form = formAround('dot.png', 'image/png')
  const body = new Blob([form.before, picture, form.after])
  const { id } = await (await fetch(`${url}/api/v1/files/?process=false`, { method: 'POST', headers: { ...headers, 'content-type': form.type }, body })).json() as { id: string }
  const again = await fetch(`${url}/api/v1/files/${id}/content`, { headers })
  assert.equal(again.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await again.arrayBuffer()), picture)
  const chatId = await send('Look', [{ type: 'image', id, url: id }])
  while (!(await saved(chatId))) await new Promise((resolve) => { setTimeout(resolve, 10) })
  assert.equal(await saved(chatId), 'You said: Look, with 3 × 2. That is all.')
})

test('a server with accounts sends the browser back with a code, and takes it for a sign-in', async (t) => {
  const { url, close } = await startNewServer({ accounts: true })
  t.after(close)
  const post = async (path: string, body: object): Promise<any> => (await fetch(url + path, { method: 'POST', body: JSON.stringify(body) })).json()
  const { session_id } = await post('/api/v1/auths/sessions/requests', { redirect_uri: 'http://127.0.0.1:9/callback', state: 'mine' })
  const page = await fetch(`${url}/auth/sessions/${session_id}`, { redirect: 'manual' })
  assert.equal(page.headers.get('location'), 'http://127.0.0.1:9/callback?code=once&state=mine')
  assert.equal((await post('/api/v1/auths/sessions/exchange', { session_id, code: 'once' })).token, 'secret')
})

test('a certificate of its own keeps everyone out who does not make an exception', async (t) => {
  const { url, close } = await startSecretServer()
  t.after(close)
  await assert.rejects(fetch(url + '/api/config'))
  const text = await new Promise<string>((resolve, reject) => get(url + '/api/config', { rejectUnauthorized: false }, async (answer) => {
    let all = ''
    for await (const part of answer) all += part
    resolve(all)
  }).on('error', reject))
  assert.equal(JSON.parse(text).name, 'Test server')
})

test('the trap notices connections and calls', async (t) => {
  const { trap, url, close } = await setTrap()
  t.after(close)
  const caught = async (): Promise<string> => (await fetch(url)).text()
  assert.equal(await caught(), '')
  await assert.rejects(fetch(`${trap}/image`))
  const call = createSocket('udp4')
  await new Promise((resolve) => { call.send('a', Number(new URL(trap).port), '127.0.0.1', resolve) })
  call.close()
  while (!(await caught()).includes('a call')) await new Promise((resolve) => { setTimeout(resolve, 10) })
  assert.match(await caught(), /^a connection\nGET \/image HTTP/)
})
