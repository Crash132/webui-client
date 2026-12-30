import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FakeServer, signIn, until, type Store } from './lib/server.ts'

const MODELS = ['a', 'b', 'c'].map((id) => ({ id, name: `Model ${id.toUpperCase()}` }))
const message = (id: string, parentId: string | null, role: string, extra: object = {}) =>
  ({ id, parentId, childrenIds: [], role, content: id, done: true, timestamp: 1, ...extra })

/** A server with a chat whose last reply came from model A, and someone's two computers. */
async function setUp({ models = ['a'] as string[] | undefined, version = '0.14.3' } = {}) {
  const server = new FakeServer()
  server.instant = false
  server.models = structuredClone(MODELS)
  const messages = [message('q', null, 'user'), message('r', 'q', 'assistant', { model: 'a' })]
  messages[0]!.childrenIds = ['r'] as never
  const id = server.addChat('Trip', { chat: { models, history: { currentId: 'r', messages: Object.fromEntries(messages.map((m) => [m.id, m])) } } })
  const newer = server.addChat('A newer chat')
  const one = await signIn(server, { version })
  const { emit } = server
  const two = await signIn(server, { version })
  const other = server.emit
  server.emit = (live) => { emit(live); other(live) }
  const saved = () => server.chats.get(id)!
  return { server, id, newer, one, two, saved, saves: () => server.log.filter((line) => line === `POST /api/v1/chats/${id}`).length }
}
const modelOf = (store: Store): string => store.currentChat(store.getState()).model
const settled = (store: Store) => until('the pick to be saved', () => !store.currentChat(store.getState()).unsavedModel)

test('a switch without a message reaches the other computer, also when it has the chat open', async () => {
  const { server, id, newer, one, two, saved } = await setUp()
  await one.openChat(id)
  await two.openChat(id)
  const before = structuredClone(saved())
  one.chooseModel('b')
  assert.equal(modelOf(one), 'b')
  await settled(one)
  assert.deepEqual(saved(), { ...before, chat: { ...before.chat, models: ['b'] } }, 'nothing else has changed, or moved')
  await one.refreshChats()
  assert.deepEqual(one.getState().chats.map((chat) => chat.id), [newer, id])

  assert.equal(modelOf(two), 'a')
  two.catchUp() // The window comes back.
  await until('the switch', () => modelOf(two) === 'b')
  // And the other way, for a chat that is left and opened again.
  await one.openChat(newer)
  two.chooseModel('c')
  await settled(two)
  await one.openChat(id)
  assert.equal(modelOf(one), 'c')
  assert.equal(server.asked.length, 0)
})

test('a switch goes out alone, so messages from elsewhere stay', async () => {
  const { id, one, saved } = await setUp()
  await one.openChat(id)
  saved().chat.history.messages.phone = message('phone', 'r', 'user')
  const sent: unknown[] = []
  const { request } = window.app
  window.app.request = (method, path, body) => { if (method === 'POST') sent.push(body); return request(method, path, body) }
  one.chooseModel('b')
  await settled(one)
  assert.deepEqual(sent, [{ chat: { models: ['b'] } }])
  assert.ok(saved().chat.history.messages.phone)
})

test('a switch with a message reaches the other computer', async () => {
  const { server, id, one, two, saved } = await setUp()
  await one.openChat(id)
  await two.openChat(id)
  one.chooseModel('b')
  await one.send(one.getState().current, 'And now?', [])
  await until('the question', () => server.asked.length)
  assert.equal(server.asked[0].model, 'b')
  assert.deepEqual(saved().chat.models, ['b'])
  await two.reloadChat(two.getState().current)
  await until('the reply to show', () => two.currentChat(two.getState()).streaming)
  assert.equal(modelOf(two), 'b')
  // Picked for the next message, while this reply is still running.
  two.chooseModel('c')
  await settled(two)
  assert.deepEqual(saved().chat.models, ['c'])
  await one.reloadChat(one.getState().current)
  assert.equal(modelOf(one), 'b', 'nothing changes the model during a reply')
  server.finish(id, server.asked[0].id)
  await until('the end of the reply', () => !one.currentChat(one.getState()).streaming)
  await one.reloadChat(one.getState().current)
  assert.equal(modelOf(one), 'c')
  assert.deepEqual(saved().chat.models, ['c'])
})

test('a pick while a message is on its way is saved after it', async () => {
  const { server, id, one, saved, saves } = await setUp()
  await one.openChat(id)
  server.slow = 'POST /api/chat/completions'
  const sending = one.send(one.getState().current, 'And now?', [])
  await until('the request', () => server.log.includes(server.slow))
  one.chooseModel('c')
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(saves(), 0, 'the message would undo it')
  server.slow = ''
  await sending
  await settled(one)
  assert.deepEqual([server.asked[0].model, saved().chat.models, modelOf(one)], ['a', ['c'], 'c'])
})

test('a pick that could not be saved stays, and is tried again', async () => {
  const { server, id, newer, one, two, saved, saves } = await setUp()
  await one.openChat(id)
  server.broken = { request: `POST /api/v1/chats/${id}`, status: 0, message: 'Offline' }
  one.chooseModel('b')
  await until('the attempt', () => saves() === 1)
  await one.reloadChat(one.getState().current)
  assert.equal(modelOf(one), 'b', "the server's older one doesn't take its place")
  await one.openChat(newer)
  one.startNewChat()
  await one.openChat(id)
  assert.equal(modelOf(one), 'b', 'also after other chats')
  server.broken = null
  one.catchUp()
  await settled(one)
  assert.deepEqual(saved().chat.models, ['b'])
  await two.openChat(id)
  assert.equal(modelOf(two), 'b')
})

test('an answer from before a pick does not undo it', async () => {
  const { server, id, one, saved } = await setUp()
  await one.openChat(id)
  server.slow = `GET /api/v1/chats/${id}`
  const reload = one.reloadChat(one.getState().current)
  one.chooseModel('b')
  await settled(one)
  saved().chat.models = ['a'] // What the answer still says.
  server.slow = ''
  await reload
  assert.equal(modelOf(one), 'b')
})

test('several picks in a row end with the last one', async () => {
  const { id, one, saved } = await setUp()
  await one.openChat(id)
  for (const model of ['b', 'c', 'b', 'c']) one.chooseModel(model)
  await settled(one)
  assert.deepEqual(saved().chat.models, ['c'])
})

test("the last reply's model counts only where none is saved", async () => {
  for (const models of [undefined, [], ['']]) {
    const { id, one } = await setUp({ models })
    await one.openChat(id)
    assert.equal(modelOf(one), 'a', JSON.stringify(models))
  }
  const { id, one } = await setUp({ models: ['c'] })
  await one.openChat(id)
  assert.equal(modelOf(one), 'c')
})

test('a saved model that is gone or hidden is not switched', async () => {
  const { server, id, one, saves } = await setUp({ models: ['gone'] })
  await one.openChat(id)
  assert.equal(modelOf(one), 'gone')
  server.models.find((m) => m.id === 'b').info = { meta: { hidden: true } }
  server.chats.get(id)!.chat.models = ['b']
  await one.loadModels()
  assert.equal(one.getState().models.length, 2)
  await one.reloadChat(one.getState().current)
  assert.equal(modelOf(one), 'b')
  assert.equal(saves(), 0)
  // One that was added since is found.
  server.models.push({ id: 'new', name: 'Brand new' })
  server.chats.get(id)!.chat.models = ['new']
  await one.reloadChat(one.getState().current)
  await until('the new model', () => one.getState().models.some((m) => m.id === 'new'))
})

test('new and temporary chats keep their model to themselves', async () => {
  const { server, one } = await setUp()
  for (const temporary of [false, true]) {
    one.startNewChat(temporary)
    const from = server.log.length
    one.chooseModel('c')
    await one.reloadChat(one.getState().current)
    one.catchUp()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(modelOf(one), 'c')
    assert.ok(!one.currentChat(one.getState()).unsavedModel)
    assert.deepEqual(server.log.slice(from).filter((line) => line.startsWith('POST')), [])
  }
})

test('on older servers the save after a reply leaves a newer pick alone', async () => {
  const { server, id, one, two, saved } = await setUp({ version: '0.9.0' })
  server.alwaysMoves = true
  await two.openChat(id)
  await one.openChat(id)
  await two.send(two.getState().current, 'And now?', [])
  await until('the question', () => server.asked.length && Object.keys(saved().chat.history.messages).length === 3)
  one.chooseModel('b')
  await settled(one)
  const { id: reply, model } = server.asked[0]
  assert.equal(model, 'a')
  server.reply({ id: reply, type: 'data', events: [{ choices: [{ delta: { content: 'Here.' } }] }] })
  server.reply({ id: reply, type: 'done' })
  await until('the reply to be saved', () => saved().chat.history.messages[reply]?.content === 'Here.')
  assert.deepEqual(saved().chat.models, ['b'])
  await until('the other computer to follow', async () => { await two.reloadChat(two.getState().current); return modelOf(two) === 'b' })
})
