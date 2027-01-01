import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FakeServer, signIn, until, type Store } from './lib/server.ts'

const message = (id: string, parentId: string | null, childrenIds: string[], extra: object = {}) =>
  ({ id, parentId, childrenIds, role: id.startsWith('q') ? 'user' : 'assistant', content: `text of ${id}`, done: true, timestamp: 1, ...extra })

/** A chat whose first question has two replies. The one that was asked for last, and that the server shows, is r2. */
async function setUp(version = '0.14.3') {
  const server = new FakeServer()
  server.instant = false
  server.models = ['a', 'b'].map((id) => ({ id, name: `Model ${id.toUpperCase()}` }))
  const messages = [message('q1', null, ['r1', 'r2'], { models: ['a'] }), message('r1', 'q1', ['q2'], { model: 'a' }), message('q2', 'r1', ['r3'], { models: ['a'] }),
    message('r3', 'q2', [], { model: 'a' }), message('r2', 'q1', [], { model: 'a' })]
  const id = server.addChat('Trip', { chat: { models: ['a'], history: { currentId: 'r2', messages: Object.fromEntries(messages.map((m) => [m.id, m])) } } })
  const app = await signIn(server, { version })
  const files: string[] = []
  window.app.saveText = async (_name, text) => { files.push(text); return true }
  await app.openChat(id)
  const exported = async (): Promise<string[]> => {
    await app.exportChat(id)
    return [...files.at(-1)!.matchAll(/text of (\w+)/g)].map((match) => match[1]!)
  }
  return { server, app, id, exported, history: () => server.chats.get(id)!.chat.history }
}
const shown = (app: Store) => app.currentChat(app.getState()).history.currentId

test('an export has the branch that is shown', async () => {
  const { app, exported } = await setUp()
  assert.deepEqual(await exported(), ['q1', 'r2'])
  app.showVersion(app.getState().current, 'r1')
  assert.deepEqual(await exported(), ['q1', 'r1', 'q2', 'r3'])
  app.showVersion(app.getState().current, 'r2')
  assert.deepEqual(await exported(), ['q1', 'r2'])
  // Exported from the list, with another chat in view.
  app.showVersion(app.getState().current, 'r1')
  app.startNewChat()
  assert.deepEqual(await exported(), ['q1', 'r2'], 'the one it opens with')
})

test('an export goes on with what another device added to that branch', async () => {
  const { app, exported, history } = await setUp()
  app.showVersion(app.getState().current, 'r1')
  history().messages.r3.childrenIds = ['q4']
  history().messages.q4 = message('q4', 'r3', [])
  assert.deepEqual(await exported(), ['q1', 'r1', 'q2', 'r3', 'q4'])
})

test('the branch that is shown stays when the window comes back, until the chat goes on elsewhere', async () => {
  const { server, app, history } = await setUp()
  const { current } = app.getState()
  app.showVersion(current, 'r1')
  // Something else about the chat has changed.
  history().messages.r2.content = 'reworked'
  await app.reloadChat(current)
  assert.equal(shown(app), 'r3')
  assert.equal(app.currentChat(app.getState()).history.messages.r2!.content, 'reworked')
  assert.equal(server.log.some((line) => line.startsWith('POST /api/v1/chats/')), false, 'looking at it changes nothing on the server')

  history().messages.r2.childrenIds = ['q4']
  history().messages.q4 = message('q4', 'r2', [])
  history().currentId = 'q4'
  await app.reloadChat(current)
  assert.equal(shown(app), 'q4')
})

test('a branch that was deleted elsewhere is left', async () => {
  const { app, history } = await setUp()
  app.showVersion(app.getState().current, 'r1')
  for (const id of ['r1', 'q2', 'r3']) delete history().messages[id]
  history().messages.q1.childrenIds = ['r2']
  await app.reloadChat(app.getState().current)
  assert.equal(shown(app), 'r2')
})

test('a reply asked for again with another model leaves the chat with that model', async () => {
  const { server, app, id } = await setUp()
  app.chooseModel('b')
  await until('the pick to be saved', () => !app.currentChat(app.getState()).unsavedModel)
  await app.answer(app.getState().current, 'q1')
  await until('the question', () => server.asked.length)
  assert.equal(server.asked[0].model, 'b')
  server.finish(id, server.asked[0].id)
  await until('the reply', () => !app.currentChat(app.getState()).streaming)
  assert.deepEqual(server.chats.get(id)!.chat.models, ['b'])
  app.startNewChat()
  await app.openChat(id)
  assert.equal(app.currentChat(app.getState()).model, 'b')
})
