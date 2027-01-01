import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { Questions } from '../src/main/questions.ts'
import { areaBetween, pixelsOf } from '../src/shared/capture.ts'
import { loader } from './lib/load.ts'
import { FakeServer, signIn, until } from './lib/server.ts'

const { load, close } = await loader()
after(close)

test('the small window opens within the screen, and stays there when it grows', async () => {
  const { fit, startIn } = await load<typeof import('../src/main/quick.ts')>('src/main/quick.ts')
  const screen = { x: 0, y: 25, width: 1920, height: 1015 }
  assert.deepEqual(startIn(screen, 640, 160), { x: 640, y: 228, width: 640, height: 160 })
  assert.deepEqual(startIn({ x: -1280, y: 0, width: 1280, height: 720 }, 640, 160), { x: -960, y: 144, width: 640, height: 160 }, 'a screen on the left')
  assert.deepEqual(fit({ x: 640, y: 800, width: 640, height: 560 }, screen), { x: 640, y: 480, width: 640, height: 560 })
  assert.deepEqual(fit({ x: 1800, y: 0, width: 640, height: 2000 }, screen), { x: 1280, y: 25, width: 640, height: 1015 })
})

test('a box on the screen becomes that part of its picture', () => {
  const size = { width: 1000, height: 500 }
  const box = areaBetween({ x: 300, y: 200 }, { x: 100, y: 50 }, size)
  assert.deepEqual(box, { x: .1, y: .1, width: .2, height: .3 }, 'in any direction')
  assert.deepEqual(pixelsOf(box, { width: 1500, height: 750 }), { x: 150, y: 75, width: 300, height: 225 }, 'at 150 %')
  const whole = { x: 0, y: 0, width: 1, height: 1 }
  assert.deepEqual(areaBetween({ x: 10, y: 10 }, { x: 13, y: 8 }, size), whole, 'a click')
  assert.deepEqual(areaBetween({ x: 500, y: 250 }, { x: 2000, y: -90 }, size), { x: .5, y: 0, width: .5, height: .5 }, 'off the edge')
  assert.deepEqual(pixelsOf(whole, { width: 1501, height: 751 }), { x: 0, y: 0, width: 1501, height: 751 })
  assert.deepEqual(pixelsOf({ x: 1, y: .5, width: 0, height: .2 }, { width: 100, height: 100 }), { x: 99, y: 50, width: 1, height: 20 }, 'never empty')
})

test('the server hears that a question is for nobody only once every window has said so', () => {
  const nobody: number[] = []
  const questions = new Questions<string>((ack) => nobody.push(ack))
  questions.ask(1, ['main', 'quick'])
  questions.decline(1, 'main')
  questions.decline(1, 'main')
  assert.deepEqual(nobody, [])
  assert.equal(questions.answer(1), true)
  assert.equal(questions.answer(1), false, 'only once')
  questions.decline(1, 'quick')
  assert.deepEqual(nobody, [])

  questions.ask(2, ['main', 'quick'])
  questions.decline(2, 'quick')
  questions.decline(2, 'main')
  questions.ask(3, [])
  questions.ask(4, ['main', 'quick'])
  questions.decline(4, 'main')
  questions.gone('quick')
  assert.deepEqual(nobody, [2, 3, 4])
})

test('a window answers only the questions about its own replies', async () => {
  const server = new FakeServer()
  server.instant = false
  const store = await signIn(server)
  await store.send(store.getState().current, 'Use a tool', [])
  const chat = () => store.currentChat(store.getState())
  await until('the reply to start', () => chat().id && chat().streaming)
  const ask = (ack: number, message_id: string, type = 'confirmation') =>
    server.emit({ events: [{ ack, chat_id: chat().id!, message_id, data: { type, data: { title: 'Sure?' } } }] })

  ask(1, 'a reply in the other window')
  ask(2, chat().streaming!.messageId, 'execute:python')
  assert.deepEqual(server.answers, [[1], [2]], 'both are declined')
  ask(3, chat().streaming!.messageId)
  assert.equal(chat().streaming!.question!.ack, 3)
  assert.equal(server.answers.length, 2)
  // The same chat can be open in both.
  server.emit({ answered: 9 })
  assert.equal(chat().streaming!.question!.ack, 3)
  server.emit({ answered: 3 })
  assert.equal(chat().streaming!.question, undefined)
})

test('a quick question moves to the main window, along with what was being written', async () => {
  const server = new FakeServer()
  const store = await signIn(server, { quick: true })
  const now = () => store.currentChat(store.getState())
  assert.deepEqual(store.getState().chats, [], 'it has no list')
  assert.equal(store.canHandOver(now(), store.getState()), false, 'nothing to move yet')

  await store.send(now().key, 'What is this?', [])
  await until('the reply', () => now().id && !now().streaming && store.canHandOver(now(), store.getState()))
  const { id, key } = now()
  const file = { key: 'f', name: 'Screenshot.png', image: true, ready: null }
  store.setUnsent(key, { text: 'And', files: [file] })
  assert.equal(store.canHandOver(now(), store.getState()), false, 'a file is still on its way')
  store.handOver()
  assert.deepEqual(server.handedOver, [])
  const ready = { type: 'image', url: 'data:image/png;base64,AAAA', name: 'Screenshot.png' }
  store.setUnsent(key, { files: [{ ...file, ready }] })
  await store.openArtifact('art', 'A map')
  assert.deepEqual(server.handedOver, [{ id, text: 'And', files: [ready], artifact: { id: 'art', title: 'A map' } }])
  assert.equal(store.getState().artifact, null, 'there is no room for it here')
  assert.notEqual(now().key, key)
  assert.equal(now().id, null)
  assert.equal(store.getState().open[key], undefined)

  // The main window had something in that chat's message box already.
  const main = await signIn(server)
  await main.openChat(id!)
  main.setUnsent(main.getState().current, { text: 'Before' })
  main.startNewChat()
  server.handOver(server.handedOver[0]!)
  const there = () => main.currentChat(main.getState())
  await until('the chat', () => there().id === id && Object.keys(there().history.messages).length === 2)
  const { text, files } = main.unsentIn(there().key, main.getState())
  assert.equal(text, 'Before\n\nAnd')
  assert.deepEqual(files.map(({ name, image, ready }) => [name, image, ready]), [['Screenshot.png', true, ready]])
})

test('a new question leaves what was being written with its chat in the main window', async () => {
  const server = new FakeServer()
  const main = await signIn(server)
  const inMain = server.handOver
  const store = await signIn(server, { quick: true })
  const now = () => store.currentChat(store.getState())
  const inBox = () => store.unsentIn(now().key, store.getState())
  store.setUnsent(now().key, { text: 'First' })
  store.startNewQuestion()
  assert.deepEqual([server.handedOver, inBox().text], [[], 'First'], 'nothing was asked yet, so it is the new question')
  await store.sendUnsent(now().key)
  await until('the reply', () => now().id && !now().streaming)
  const { id, key } = now()

  const file = { key: 'f', name: 'notes.txt', image: false, ready: null }
  store.setUnsent(key, { text: 'And', files: [file] })
  store.startNewQuestion()
  assert.equal(now().key, key, 'a file is still on its way')
  assert.match(store.getState().toast!, /isn't sent yet/)
  const ready = { type: 'file', id: 'f1', url: 'f1', name: 'notes.txt' }
  store.setUnsent(key, { files: [{ ...file, ready }] })
  store.startNewQuestion()
  assert.deepEqual(server.handedOver, [{ id, text: 'And', files: [ready], waiting: true }])
  assert.deepEqual([now().id, inBox()], [null, { text: '', files: [] }])

  const before = main.getState().current
  main.setUnsent(before, { text: 'Something else' })
  inMain(server.handedOver[0]!)
  assert.equal(main.getState().current, before, 'the main window shows what it did')
  await main.openChat(server.addChat('Another'))
  await main.openChat(id!)
  const there = main.currentChat(main.getState())
  assert.equal(Object.keys(there.history.messages).length, 2)
  const { text, files } = main.unsentIn(there.key, main.getState())
  assert.deepEqual([text, files.map((f) => f.ready)], ['And', [ready]])
  assert.equal(main.unsentIn(before, main.getState()).text, 'Something else')
})

test('a reply that is being written goes on in the main window', async () => {
  const server = new FakeServer()
  server.instant = false
  const store = await signIn(server, { quick: true })
  const now = () => store.currentChat(store.getState())
  await store.send(now().key, 'Tell me a story', [])
  await until('it to be movable', () => store.canHandOver(now(), store.getState()))
  const { messageId } = now().streaming!
  const id = now().id!
  store.handOver()
  assert.equal(now().streaming, null)

  const main = await signIn(server)
  server.handOver(server.handedOver[0]!)
  const there = () => main.currentChat(main.getState())
  await until('the reply', () => there().id === id && there().streaming?.messageId === messageId)
  server.finish(id, messageId)
  await until('the end', () => !there().streaming)
  assert.equal(there().history.messages[messageId]!.content, 'Done.')
})
