import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FakeServer, signIn, until, type Store } from './lib/server.ts'

const current = (app: Store) => app.currentChat(app.getState())
const draft = (app: Store): string => app.unsentIn(app.getState().current, app.getState()).text
const type = (app: Store, text: string): void => app.setUnsent(app.getState().current, { text })

test('pictures are not kept for whoever signs in next', async () => {
  const app = await signIn(new FakeServer())
  let owner = 'first'
  window.app.dataUrl = async () => ({ ok: true, data: `data:image/png;base64,${owner}` })
  window.app.signOut = async () => {}
  const picture = { type: 'image', id: 'p1', url: 'p1' }
  assert.match((await app.imageData(picture))!, /first/)
  owner = 'second'
  assert.match((await app.imageData(picture))!, /first/, 'loaded once')
  await app.signOut()
  await app.signedIn()
  assert.match((await app.imageData(picture))!, /second/)
})

test('a picture that fails for one person is not loaded again for the next', async () => {
  const app = await signIn(new FakeServer())
  const picture = { type: 'image', id: 'p1', url: 'p1' }
  let refuse = (): void => {}
  let loads = 0
  window.app.signOut = async () => {}
  window.app.dataUrl = () => new Promise((resolve) => { refuse = () => resolve({ ok: false, status: 401, message: 'That was for an earlier sign-in.' }) })
  const late = app.imageData(picture)
  await app.signOut()
  await app.signedIn()
  window.app.dataUrl = async () => { loads++; return { ok: true, data: 'data:image/png;base64,second' } }
  await app.imageData(picture)
  refuse()
  assert.equal(await late, null)
  await app.imageData(picture)
  assert.equal(loads, 1)
})

test('a new chat that was not sent is there again with the next new chat', async () => {
  const server = new FakeServer()
  const id = server.addChat('Saved')
  const app = await signIn(server)
  const file = { key: 'f', name: 'notes.txt', image: false, ready: null }
  type(app, 'Half a thought')
  app.setUnsent(app.getState().current, { files: [file] })
  const { key } = current(app)
  await app.openChat(id)
  assert.equal(draft(app), '')
  // Its upload ends meanwhile.
  app.setUnsent(key, ({ files }) => ({ files: files.map((f) => ({ ...f, ready: { type: 'file', id: 'f1' } })) }))
  app.startNewChat()
  assert.equal(draft(app), 'Half a thought')
  assert.equal(app.unsentIn(key, app.getState()).files[0]!.ready!.id, 'f1')
  app.startNewChat()
  assert.equal(draft(app), 'Half a thought', 'nothing is lost by choosing it twice')

  await app.send(key, draft(app), [])
  app.setUnsent(key, { text: '', files: [] })
  await until('the reply', () => !current(app).streaming)
  app.startNewChat()
  assert.equal(draft(app), '')
  assert.notEqual(current(app).key, key)
  await app.openChat(id)
  app.startNewChat()
  assert.equal(Object.values(app.getState().open).filter((chat) => !chat.id).length, 1, 'empty ones are not kept')
})

test('a temporary chat that was not sent does not turn into one that is saved by itself', async () => {
  const server = new FakeServer()
  const id = server.addChat('Saved')
  const app = await signIn(server)
  type(app, 'Between us')
  app.startNewChat(true)
  assert.deepEqual([draft(app), current(app).temporary], ['Between us', true], 'switched with the text there')
  await app.openChat(id)
  app.startNewChat()
  assert.deepEqual([draft(app), current(app).temporary], ['', false])
  app.startNewChat(true)
  assert.deepEqual([draft(app), current(app).temporary], ['Between us', true])
  app.startNewChat()
  assert.deepEqual([draft(app), current(app).temporary], ['Between us', false])
})

test('a new chat in a section keeps its text and its section', async () => {
  const server = new FakeServer()
  const id = server.addChat('Saved')
  const [work, home] = [server.addFolder('Work'), server.addFolder('Home')]
  const app = await signIn(server)
  const now = () => [draft(app), current(app).folderId]
  app.startNewChat(false, work)
  type(app, 'For work')
  await app.openChat(id)
  app.startNewChat(false, home)
  assert.deepEqual(now(), ['', home])
  app.startNewChat()
  assert.deepEqual(now(), ['For work', work])
  app.startNewChat()
  assert.deepEqual(now(), ['For work', undefined], 'chosen with the text in view')
})

test('older chats go on loading when newer ones have moved the pages', async () => {
  const server = new FakeServer()
  for (let i = 0; i < 200; i++) server.addChat(`Chat ${i}`)
  const app = await signIn(server)
  assert.equal(app.getState().chats.length, 60)
  // From another device, which this one hasn't heard of.
  for (let i = 0; i < 70; i++) server.addChat(`Newer ${i}`)
  for (let size = 60; app.getState().moreChats; size = app.getState().chats.length) {
    await app.loadMoreChats()
    assert.ok(app.getState().chats.length > size || !app.getState().moreChats, `stuck at ${size}`)
  }
  for (let i = 0; i < 200; i++) assert.ok(app.getState().chats.some((chat) => chat.title === `Chat ${i}`), `Chat ${i}`)
})

test('a reply ends when its chat is deleted on another device', async () => {
  const server = new FakeServer()
  server.instant = false
  const app = await signIn(server, { live: null })
  await app.send(app.getState().current, 'Hi', [])
  await until('the chat', () => current(app).id)
  const { id } = current(app)
  server.chats.delete(id!)
  await until('the end of the reply', () => !current(app).streaming)
  const { history, saveError } = current(app)
  assert.match(JSON.stringify(history.messages[history.currentId!]!.error), /may have been deleted/)
  assert.equal(saveError, null, 'there is nothing to save it to')
  const asked = server.log.filter((line) => line.includes(id!)).length
  await new Promise((resolve) => setTimeout(resolve, 1200))
  assert.equal(server.log.filter((line) => line.includes(id!)).length, asked, 'and it is left alone')
})

test('loading older chats ends if the server sends the same page again and again', async () => {
  const server = new FakeServer()
  for (let i = 0; i < 130; i++) server.addChat(`Chat ${i}`)
  const app = await signIn(server)
  const { request } = window.app
  let asked = 0
  window.app.request = (method, path, body) => {
    if (!path.startsWith('/api/v1/chats/?page=')) return request(method, path, body)
    // Without a limit here, the test would never end.
    return ++asked > 20 ? Promise.resolve({ ok: false, status: 500, message: 'Too many' }) : request(method, path.replace(/page=\d+/, 'page=1'), body)
  }
  await app.loadMoreChats()
  assert.ok(asked <= 2, `asked ${asked} times`)
  assert.equal(app.getState().chats.length, 60)
  assert.equal(app.getState().moreChats, false)
})

test('a reply is followed to its end when only its status cannot be had', async () => {
  for (const status of [401, 403, 404]) {
    const server = new FakeServer()
    server.instant = false
    const app = await signIn(server, { live: null })
    await app.send(app.getState().current, 'Hi', [])
    await until('the chat', () => current(app).id)
    const { id, streaming } = current(app)
    server.broken = { request: `GET /api/v1/chats/${id}/runs`, status, message: 'No' }
    const asked = (): number => server.log.filter((line) => line.endsWith('/runs')).length
    await until('the refusal', () => asked() > 1)
    assert.ok(current(app).streaming, `still going after ${status}`)
    server.finish(id!, streaming!.messageId)
    await until('the end of the reply', () => !current(app).streaming)
    const reply = current(app).history.messages[streaming!.messageId]!
    assert.deepEqual([reply.content, reply.error], ['Done.', undefined])
  }
})
