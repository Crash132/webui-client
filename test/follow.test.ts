import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allows, extrasFor, type Offer } from '../src/shared/extras.ts'
import { FakeServer, signIn, until, type Store } from './lib/server.ts'

/** An administrator changes things on the server while the app is open. The next message has to go by that. */

const OFF = { web_search: false, image_generation: false, video_generation: false, code_interpreter: false, memory: false }
const FEATURES = ['image_generation', 'video_generation', 'code_interpreter', 'web_search']

/** A server with an image tool from xAI and one that makes images itself, and a model that uses the tool. */
async function setUp(options: Parameters<typeof signIn>[1] = {}, meta: object = {}) {
  const server = new FakeServer()
  server.tools = [{ id: 'xai_images' }, { id: 'weather' }, { id: 'server:notes' }]
  server.config.features = { enable_image_generation: true }
  server.user.permissions = { features: { image_generation: true } }
  server.models = [{ id: 'plain', name: 'Plain', filters: [], info: { meta: { toolIds: ['xai_images', 'weather'], ...meta } } }]
  const app = await signIn(server, options)
  /** Sends a message in the open chat, and gives what the server got. */
  const say = async (text = 'Hi') => {
    const before = server.asked.length
    await app.send(app.getState().current, text, [])
    await until('the message', () => server.asked.length > before)
    await until('the reply', () => !app.currentChat(app.getState()).streaming)
    return server.asked.at(-1)
  }
  return { server, app, say, meta: server.models[0].info.meta }
}
const LEGACY = { function_calling: 'legacy' }
const images = (app: Store) => app.imagesFor(app.currentChat(app.getState()), app.getState())
const pressed = (app: Store) => app.imagesOn(app.currentChat(app.getState()), app.getState())
const loads = (server: FakeServer): number => server.log.filter((line) => line === 'GET /api/models').length

test('a tool that is removed on the server is not used again, in an old chat or a new one', async () => {
  const { server, app, say } = await setUp()
  assert.deepEqual((await say()).tool_ids, ['xai_images', 'weather'])
  // Switched off or deleted. The model still lists it.
  server.tools = server.tools.filter((tool) => tool.id !== 'xai_images')
  assert.deepEqual((await say('In the old chat')).tool_ids, ['weather'])
  app.startNewChat()
  assert.deepEqual((await say('In a new chat')).tool_ids, ['weather'])
  assert.notEqual(server.asked[1].chat_id, undefined)
  assert.equal(server.asked[2].chat_id, undefined)
})

test('a tool that is taken away from the model is not used again, in an old chat or a new one', async () => {
  const { say, app, meta } = await setUp()
  await say()
  meta.toolIds = []
  assert.equal('tool_ids' in await say(), false)
  app.startNewChat()
  assert.equal('tool_ids' in await say(), false)
})

test('another image generator counts from the next message on', async () => {
  const { server, app, say, meta } = await setUp({}, { imageModelId: 'grok-image' })
  assert.deepEqual((await say()).features.image_generation, { model: 'grok-image' })
  meta.imageModelId = 'flux-2'
  server.tools = []
  const next = await say()
  assert.deepEqual([next.features.image_generation, 'tool_ids' in next], [{ model: 'flux-2' }, false])
  // Left to the server.
  delete meta.imageModelId
  assert.equal((await say()).features.image_generation, true)
  server.config.features.enable_image_generation = false
  assert.equal((await say()).features.image_generation, false)
  assert.equal(images(app), 'off')
})

test('a lost permission or ability counts from the next message on', async () => {
  const { server, app, say, meta } = await setUp()
  server.user.permissions = { features: { image_generation: false } }
  assert.equal((await say()).features.image_generation, false)
  server.user.role = 'admin'
  assert.equal((await say()).features.image_generation, true, 'administrators need no permission')
  meta.capabilities = { image_generation: false }
  assert.equal((await say()).features.image_generation, false)
  assert.equal(images(app), 'off')
})

test('changes show when the window comes back and when a new chat starts', async () => {
  const { server, app, meta } = await setUp()
  assert.equal(images(app), 'auto')
  server.models[0].info.params = LEGACY
  app.catchUp()
  await until('the button', () => images(app) === 'ask')
  assert.equal(pressed(app), false, 'off unless the model says otherwise')
  meta.defaultFeatureIds = ['image_generation']
  app.catchUp()
  await until('the default', () => pressed(app))
  server.config.features.enable_image_generation = false
  app.startNewChat()
  await until('the button to go', () => images(app) === 'off')
  assert.equal(app.getState().app!.server!.config.features.enable_image_generation, false)
})

test('once the server is in reach again, what was missing comes by itself', async () => {
  const { server, app, say } = await setUp()
  const id = server.addChat('Trip', { chat: { models: ['plain'], history: { currentId: 'q', messages: { q: { id: 'q', parentId: null, childrenIds: [], role: 'user', content: 'Where to?', timestamp: 1 } } } } })
  const problems = (): unknown[] => {
    const { current, open, chatsError, modelsError } = app.getState()
    return [open[current]!.loadError, chatsError, modelsError]
  }
  server.emit({ id: null })
  server.broken = { request: '', status: 0, message: 'You are offline.' }
  app.catchUp()
  await app.openChat(id)
  await until('the errors', () => problems().every((error) => error === 'You are offline.'))
  server.broken = null
  server.emit({ id: 'again' })
  await until('the chat', () => app.currentChat(app.getState()).history.messages.q)
  await until('the rest', () => problems().every((error) => error === null))

  // With nothing missing, there is no need to load everything again.
  await say()
  const before = loads(server)
  server.emit({ id: null })
  server.emit({ id: 'once more' })
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(loads(server), before)
})

test('a model that calls its tools itself can always make images', async () => {
  const { server, app, say } = await setUp()
  assert.equal((await say()).features.image_generation, true, 'also if they are not on by default')
  // Chosen on the web page. Now the server would make one for every message.
  server.settings = { ui: { params: LEGACY } }
  assert.equal((await say()).features.image_generation, false)
  assert.equal(images(app), 'ask')
  // The chat's own setting comes first.
  app.currentChat(app.getState()).params = { function_calling: 'native' }
  assert.equal((await say()).features.image_generation, true)
})

test('with legacy tool calling, the Image button is for one chat, and stays as it was set', async () => {
  const { server, app, say, meta } = await setUp({}, { defaultFeatureIds: ['image_generation'] })
  server.models[0].info.params = LEGACY
  await app.loadModels()
  assert.deepEqual([images(app), pressed(app)], ['ask', true])
  app.setImages(false)
  assert.equal((await say()).features.image_generation, false)
  app.startNewChat()
  assert.equal(pressed(app), true)
  meta.defaultFeatureIds = []
  app.setImages(true)
  assert.equal((await say()).features.image_generation, true)
  app.startNewChat()
  assert.equal((await say()).features.image_generation, false)
})

test('if the server cannot be asked, the message goes without tools and says so', async () => {
  const { server, app, say } = await setUp({ features: { enable_web_search: true }, user: { permissions: { features: { image_generation: true, web_search: true } } } })
  const full = await say()
  assert.deepEqual([full.tool_ids, full.features], [['xai_images', 'weather'], { ...OFF, web_search: true, image_generation: true }])
  for (const request of ['GET /api/models', 'GET /api/config', 'GET /api/v1/tools/', 'GET /api/v1/auths/', 'GET /api/v1/users/user/settings']) {
    app.toast('')
    server.broken = { request, status: 500, message: 'no' }
    const { tool_ids, features, params } = await say()
    assert.deepEqual([tool_ids, features, params.tool_approval_mode], [undefined, OFF, 'ask'], request)
    assert.match(app.getState().toast!, /goes without tools/)
  }
  server.broken = null
  assert.deepEqual((await say()).tool_ids, ['xai_images', 'weather'], 'and the next one has them again')
})

test('a server that takes too long to answer does not hold up a message for long', async () => {
  const { server, app, say } = await setUp()
  await say()
  const begun = Date.now()
  server.slow = 'GET /api/v1/tools'
  assert.equal('tool_ids' in await say(), false)
  assert.ok(Date.now() - begun < 4500)
  assert.match(app.getState().toast!, /goes without tools/)
  server.slow = ''
})

test('an answer that was overtaken by a newer one is not used', async () => {
  const { server, app } = await setUp()
  const { request } = window.app
  let release = (): void => {}
  window.app.request = async (method, path, body) => {
    const reply = await request(method, path, body)
    if (path === '/api/models') await new Promise<void>((resolve) => { release = resolve })
    return reply as any
  }
  app.catchUp()
  await until('the old answer', () => loads(server) === 2)
  const old = release
  window.app.request = request
  server.models[0].name = 'Renamed'
  await app.loadModels()
  old()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(app.getState().models[0]!.name, 'Renamed')
})

test('older servers and temporary chats without a live connection', async () => {
  // Tools yes, images no: those would only be announced to the web page.
  const old = await setUp({ version: '0.13.5' }, { defaultFeatureIds: ['image_generation'] })
  old.server.config.features.enable_memories = true
  assert.equal(images(old.app), 'off')
  await old.app.send(old.app.getState().current, 'Hi', [])
  await until('the message', () => old.server.asked.length)
  assert.deepEqual([old.server.asked[0].tool_ids, old.server.asked[0].features], [['xai_images', 'weather'], { ...OFF, memory: true }])

  const keyed = await setUp({ live: null, user: { id: '' } }, { defaultFeatureIds: ['image_generation'] })
  keyed.app.startNewChat(true)
  assert.equal(images(keyed.app), 'off')
  await keyed.app.send(keyed.app.getState().current, 'Hi', [])
  await until('the message', () => keyed.server.asked.length)
  assert.deepEqual([keyed.server.asked[0].tool_ids, keyed.server.asked[0].features], [undefined, OFF])
})

test('what goes with a message, as on the web page', () => {
  const offer: Offer = {
    tools: [{ id: 'a' }, { id: 'b' }, { id: 'server:s' }, { id: 'server:mcp:m', authenticated: false }],
    skills: [{ id: 'write', is_active: true }, { id: 'draw', is_active: false }], settings: { ui: { tools: ['b', 'gone'] } }
  }
  const on = Object.fromEntries(FEATURES.map((name) => [`enable_${name}`, true]))
  const all = (meta: any, { features = {}, ...rest }: any = {}) => extrasFor({
    config: { name: '', version: '0.14.3', features: { ...on, ...features }, code: { interpreter_engine: 'jupyter' } },
    user: { id: 'me', name: '', email: '', role: 'admin' }, model: { info: { meta }, filters: ['polite'] }, offer,
    tools: true, webSearch: false, images: false, ...rest
  })
  assert.deepEqual(all({}), { features: OFF, tool_ids: ['b'] }, "the user's own tools, as far as they are still there")
  assert.deepEqual(all({ toolIds: null }).tool_ids, ['b'])
  assert.equal(all({ toolIds: [] }).tool_ids, undefined, 'a model set to none')
  const four = ['a', 'server:s', 'server:mcp:m', 'gone']
  assert.deepEqual(all({ toolIds: four }).tool_ids, ['a', 'server:s'], 'not one that needs a sign-in first')
  assert.deepEqual(all({ toolIds: four }, { features: { enable_tools: false } }).tool_ids, ['server:s'])
  assert.deepEqual(all({ toolIds: four }, { features: { enable_tool_servers: false } }).tool_ids, ['a'])

  const more = { defaultFilterIds: ['polite', 'gone'], skillIds: ['write', 'draw', 'gone'] }
  assert.deepEqual([all(more).filter_ids, all(more).skill_ids], [['polite'], ['write']])
  assert.equal(all(more, { features: { enable_functions: false } }).filter_ids, undefined)

  const media = { defaultFeatureIds: FEATURES, videoModelId: 'film', imageModelId: 'flux' }
  assert.deepEqual(all(media).features, { ...OFF, video_generation: { model: 'film' }, code_interpreter: true }, 'images and search are decided elsewhere')
  assert.deepEqual(all(media, { images: true }).features.image_generation, { model: 'flux' })
  assert.deepEqual(all(media, { tools: false, images: true }).features, OFF)
  assert.deepEqual(all(media, { model: undefined }), { features: OFF }, 'a model that is gone')

  const remembers = (memory: unknown, features: object, meta = {}, user: object = { role: 'admin' }): unknown =>
    all(meta, { features, user, offer: { ...offer, settings: { ui: { memory } } } }).features.memory
  assert.equal(remembers(undefined, { enable_memories: true }), true)
  assert.equal(remembers(false, { enable_memories: true }), false, "the user's own choice")
  assert.equal(remembers(true, { enable_memories: false }), false)
  assert.equal(remembers(true, { enable_memories: true }, { capabilities: { memory: false } }), false)
  assert.equal(remembers(true, { enable_memories: true }, {}, { role: 'user', permissions: { features: { memories: false } } }), false)
})

test('when a feature is there', () => {
  const user: any = { role: 'user', permissions: { features: { code_interpreter: true, image_generation: true } } }
  const config = (engine?: string, version = '0.14.3'): any => ({ version, features: { enable_code_interpreter: true, enable_image_generation: true }, code: { interpreter_engine: engine } })
  assert.equal(allows('code_interpreter', config('jupyter'), user, {}), true)
  for (const engine of ['pyodide', undefined]) assert.equal(allows('code_interpreter', config(engine), user, {}), false, 'only the web page can run that')
  assert.equal(allows('image_generation', config(), user, undefined), true)
  assert.equal(allows('image_generation', config(undefined, '0.13.5'), user, undefined), false)
  assert.equal(allows('image_generation', config(), { ...user, permissions: undefined }, undefined), false)
  assert.equal(allows('video_generation', config(), user, undefined), false)
  assert.equal(allows('image_generation', undefined, user, undefined), false)
})
