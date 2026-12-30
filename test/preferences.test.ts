import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signInAddress, signInsFor } from '../src/shared/extras.ts'
import { paramsFor, streams, systemPrompt } from '../src/shared/preferences.ts'
import { FakeServer, signIn, until } from './lib/server.ts'

/** What someone set up on the web page has to count here too, and nothing may go missing without a word. */

async function setUp(options: Parameters<typeof signIn>[1] = {}, ui: object = {}) {
  const server = new FakeServer()
  server.settings = { ui }
  const app = await signIn(server, options)
  const say = async () => {
    const before = server.asked.length
    await app.send(app.getState().current, 'Hi', [])
    await until('the message', () => server.asked.length > before)
    return server.asked.at(-1)
  }
  const done = () => until('the reply', () => !app.currentChat(app.getState()).streaming)
  return { server, app, say, done }
}
const system = (body: any): unknown => body.messages.find((m: any) => m.role === 'system')?.content
const own = (app: any, settings: object): void => { Object.assign(app.getState().app.settings, settings) }

test('the system prompt and parameters from the web page go with every message', async () => {
  const { server, say, done } = await setUp({}, { system: 'Be brief.', params: { temperature: 0.2, top_p: 0.5, seed: null, custom_params: { a: '1' } } })
  const first = await say()
  assert.equal(system(first), 'Be brief.')
  assert.deepEqual(first.params, { temperature: 0.2, top_p: 0.5, custom_params: { a: '1' } })
  assert.equal(first.stream, true)
  await done()
  // Changed on the web page while the app is open.
  server.settings = { ui: { system: 'Rhyme.', params: { top_p: 0.9, stream_response: false } } }
  const next = await say()
  assert.deepEqual([system(next), next.params.top_p, 'temperature' in next.params, next.stream], ['Rhyme.', 0.9, false, false])
})

test("the chat's own settings come first, then the app's, then those for all chats", async () => {
  const { server, app, say, done } = await setUp({}, { system: 'web', params: { temperature: 0.1, top_p: 0.5 } })
  own(app, { instructions: ' app ', temperature: 1 })
  const plain = await say()
  assert.deepEqual([system(plain), plain.params], ['app', { temperature: 1, top_p: 0.5 }])
  await done()
  const id = server.addChat('With settings', { chat: { params: { system: 'chat', temperature: 0, top_p: null }, models: ['plain'], history: { currentId: null, messages: {} } } })
  await app.openChat(id)
  const chat = await say()
  assert.deepEqual([system(chat), chat.params], ['chat', { temperature: 0, top_p: 0.5 }])
})

test('settings from the web page never decide that tools need not ask, if that cannot be checked', async () => {
  const { server, app, say, done } = await setUp({}, { system: 'web', params: { tool_approval_mode: 'full', top_p: 0.5 } })
  assert.equal((await say()).params.tool_approval_mode, 'full')
  await done()
  server.broken = { request: 'GET /api/v1/users/user/settings', status: 500, message: 'no' }
  const unsure = await say()
  assert.deepEqual([system(unsure), unsure.params], ['web', { top_p: 0.5, tool_approval_mode: 'ask' }], 'the last known ones, except for that')
  assert.doesNotMatch(app.getState().toast!, /your settings/)
})

test('a message says so if nobody knows the settings', async () => {
  const server = new FakeServer()
  server.broken = { request: 'GET /api/v1/users/user/settings', status: 500, message: 'no' }
  const app = await signIn(server)
  await app.send(app.getState().current, 'Hi', [])
  await until('the message', () => server.asked.length)
  assert.match(app.getState().toast!, /without your settings from the web page/)
})

test('another person who signs in gets none of the settings', async () => {
  const { app } = await setUp({}, { system: 'mine' })
  assert.equal(app.getState().web?.system, 'mine')
  window.app.signOut = async () => {}
  await app.signOut()
  assert.deepEqual([app.getState().web, app.getState().tools], [null, []])
})

test('older servers get them too, but always stream', async () => {
  const { say } = await setUp({ version: '0.13.5' }, { system: 'web', params: { top_p: 0.5, stream_response: false, function_calling: 'native', tool_approval_mode: 'full' } })
  const body = await say()
  assert.deepEqual([system(body), body.stream, body.params], ['web', true, { top_p: 0.5, stream_response: false, function_calling: 'legacy' }])
})

test('with legacy tool calling chosen on the web page, a search takes the button', async () => {
  const search = { features: { enable_web_search: true }, user: { role: 'admin' } }
  const { app, say } = await setUp(search, { params: { function_calling: 'legacy' } })
  assert.equal(app.webSearchFor(app.currentChat(app.getState()), app.getState()), 'ask')
  assert.equal((await say()).features.web_search, false, 'the server would search for every message')
})

test('what comes first', () => {
  assert.equal(systemPrompt({ system: '' }, '  ', { system: ' web ' }), 'web')
  assert.equal(systemPrompt(undefined, '', null), '')
  assert.deepEqual(paramsFor(null, null, { params: { stop: 'END, \\n,,a"b' } }), { stop: ['END', '\n', 'a"b'] }, 'written as on the web page')
  assert.deepEqual(paramsFor({ stop: ['x'] }, null, { params: { stop: 'END' } }), { stop: ['x'] })
  assert.deepEqual(paramsFor({ system: 's', tool_approval_mode: 'full', model_controls: {} }, null, null), {})
  assert.equal(streams({ stream_response: true }, { stream_response: false }, null), true, "the model's setting wins")
  assert.equal(streams(null, { stream_response: false }, { params: { stream_response: true } }), false)
  assert.equal(streams(undefined, undefined, undefined), true)
})

test('a tool that needs a sign-in is named, and used once that is done', async () => {
  const { server, app, say, done } = await setUp()
  const github = { id: 'server:mcp:git:hub/1', name: 'GitHub', authenticated: false }
  server.tools = [github, { id: 'server:mcp:other', name: 'Other', authenticated: false }]
  server.models = [{ id: 'plain', name: 'Plain', info: { meta: { toolIds: [github.id] } } }]
  assert.equal('tool_ids' in await say(), false)
  await done()
  const waiting = (): string[] => {
    const s = app.getState()
    return signInsFor(s.app!.server!.config, s.models[0]!.info, s.tools, s.web).map((tool) => tool.name!)
  }
  assert.deepEqual(waiting(), ['GitHub'], 'not one that the model has no use for')
  app.signInToTool(github)
  assert.deepEqual(server.artifactView.external, ['http://server/oauth/clients/mcp:hub%2F1/authorize'])
  // Done in the browser.
  github.authenticated = true
  app.catchUp()
  await until('the answer', () => !waiting().length)
  assert.deepEqual((await say()).tool_ids, [github.id])
})

test('where to sign in stays on the server', () => {
  assert.equal(signInAddress('https://chat.example', 'server:mcp:linear'), 'https://chat.example/oauth/clients/mcp:linear/authorize')
  assert.equal(signInAddress('https://chat.example', 'server:mcp:../../x?y'), 'https://chat.example/oauth/clients/mcp:..%2F..%2Fx%3Fy/authorize')
  assert.equal(signInAddress('https://chat.example', 'server:notes'), 'https://chat.example')
  const config = (features = {}): any => ({ version: '0.14.3', features })
  const tools = [{ id: 'server:mcp:m', authenticated: false }]
  assert.equal(signInsFor(config(), {}, tools, { tools: ['server:mcp:m'] }).length, 1, "one of the person's own tools")
  assert.equal(signInsFor(config({ enable_tool_servers: false }), {}, tools, { tools: ['server:mcp:m'] }).length, 0)
  assert.equal(signInsFor(config(), { meta: { toolIds: [] } }, tools, { tools: ['server:mcp:m'] }).length, 0)
})
