import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tasksIn, unfinished } from '../src/shared/native.ts'
import { FakeServer, signIn, until } from './lib/server.ts'

/** The list a model keeps with its write_todos tool, as tools/builtin.py saves and sends it. */
const todos = (...statuses: string[]) => statuses.map((status, i) => ({ id: String(i + 1), content: `Step ${i + 1}`, status }))

test('reads a list of tasks, and leaves out what makes no sense', () => {
  assert.deepEqual(tasksIn({ todos: [...todos('completed', 'in_progress', 'odd'), { content: ' ' }, { content: 5 }, null] }),
    [{ text: 'Step 1', status: 'completed' }, { text: 'Step 2', status: 'in_progress' }, { text: 'Step 3', status: 'pending' }])
  for (const nothing of [undefined, null, {}, { todos: null }, { todos: 'x' }]) assert.deepEqual(tasksIn(nothing), [])
  assert.equal(unfinished(tasksIn({ todos: todos('completed', 'cancelled') })), false)
  assert.equal(unfinished(tasksIn({ todos: todos('completed', 'pending') })), true)
})

/** A chat with a reply under way. */
async function setUp(live: string | null) {
  const server = new FakeServer()
  server.instant = false
  const store = await signIn(server, { live })
  await store.send(store.getState().current, 'Do all of it', [])
  const chat = () => store.currentChat(store.getState())
  await until('the chat', () => chat().id)
  return { server, store, chat, id: chat().id!, messageId: chat().streaming!.messageId, statuses: () => chat().tasks?.map((task) => task.status).join() }
}

test('the tasks follow the live connection, each list in place of the last', async () => {
  const { server, store, id, messageId, statuses } = await setUp('live')
  const say = (...now: string[]): void => server.emit({ events: [{ chat_id: id, message_id: messageId, data: { type: 'chat:message:todos', data: { todos: todos(...now) } } }] })
  say('in_progress', 'pending')
  assert.equal(statuses(), 'in_progress,pending')
  say('completed', 'in_progress', 'pending')
  assert.equal(statuses(), 'completed,in_progress,pending')
  // They belong to that chat alone.
  store.startNewChat()
  assert.equal(statuses(), undefined)
})

test('without a live connection the tasks come with the saved chat', async () => {
  const { server, id, messageId, chat, statuses } = await setUp(null)
  server.chats.get(id)!.todos = todos('completed', 'in_progress')
  await until('the tasks', () => statuses() === 'completed,in_progress')
  server.chats.get(id)!.todos = todos('completed', 'completed')
  server.finish(id, messageId)
  await until('the end', () => !chat().streaming)
  assert.equal(statuses(), 'completed,completed')
})
