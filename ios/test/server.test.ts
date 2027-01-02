import assert from 'node:assert/strict'
import test from 'node:test'
import { io } from 'socket.io-client'
// @ts-expect-error It has no types.
import { startNewServer } from './server.mjs'

test('the new server writes a reply word by word, and keeps it', async () => {
  const { url, close } = await startNewServer()
  const socket = io(url, { path: '/ws/socket.io', transports: ['polling'] })
  try {
    assert.equal((await socket.emitWithAck('user-join', { auth: { token: 'secret' } })).id, 'me')
    const ask = async (method: string, path: string, body?: object): Promise<any> =>
      (await fetch(url + path, { method, headers: { authorization: 'Bearer secret' }, body: body && JSON.stringify(body) })).json()
    let text = ''
    const ended = new Promise<void>((resolve) => socket.on('events', ({ data: { data } }) => {
      text += data.delta ?? ''
      if (data.done) resolve()
    }))
    const { chat_id } = await ask('POST', '/api/chat/completions', {
      id: 'reply', model: 'plain', parent_id: null, params: {}, user_message: { id: 'question', content: 'Hi', models: ['plain'] }
    })
    await ended
    assert.equal(text, 'You said: Hi. That is all.')
    assert.equal((await ask('GET', `/api/v1/chats/${chat_id}`)).chat.history.messages.reply.content, text)
  } finally {
    socket.close()
    close()
  }
})
