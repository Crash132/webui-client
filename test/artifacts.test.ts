import assert from 'node:assert/strict'
import { test } from 'node:test'
import { artifactsAfter, artifactsIn, chatsAround, openedPage, settingsWithoutTools, settingsWithTools, whyNoArtifacts, type Artifact, type MadeArtifact, type Site } from '../src/shared/artifacts.ts'
import { FakeServer, signIn, until, type SavedArtifact } from './lib/server.ts'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
let calls = 0
/** A tool call and its result, as the server saves them. */
const used = (args: object, result: unknown, name = 'manage_artifact'): object[] => {
  const call_id = `c${++calls}`
  return [
    { type: 'function_call', call_id, name, arguments: JSON.stringify(args) },
    { type: 'function_call_output', call_id, output: [{ type: 'input_text', text: typeof result === 'string' ? result : JSON.stringify(result) }] }
  ]
}
const ok = (id: string, title?: string): object => ({ status: 'success', id, title, files: [], tools: [] })

test('finds the artifacts of a reply in its saved tool results', () => {
  assert.deepEqual(artifactsIn([
    ...used({ method: 'create', title: 'List' }, ok(A, 'List')),
    ...used({ method: 'update', id: A, open: false }, ok(A, 'Packing list')),
    ...used({ method: 'create', open: false }, ok(B, 'Quiet'))
  ]), [{ id: A, title: 'Packing list', opens: true }, { id: B, title: 'Quiet', opens: false }])
  // Only reading one, a failure, one that was deleted again, another tool, and things that make no sense.
  assert.deepEqual(artifactsIn([
    ...used({ method: 'view', id: A }, ok(A, 'Read')),
    ...used({ method: 'view', id: A, path: 'index.html' }, '<!doctype html>'),
    ...used({ method: 'update', id: A }, { error: 'No', code: 'x' }),
    ...used({ method: 'create' }, ok(B, 'Gone')), ...used({ method: 'delete', id: B }, { status: 'success', id: B }),
    ...used({ method: 'create' }, ok(A, 'Note'), 'manage_note'),
    ...used({ method: 'create' }, ok('../../etc', 'Odd')),
    { type: 'function_call', call_id: 'running', name: 'manage_artifact', arguments: '{"method":"cre' }, null, 5
  ]), [])
  assert.deepEqual(artifactsIn(used({ method: 'view', id: A, open: true }, ok(A, 'Shown'))), [{ id: A, title: 'Shown', opens: true }])
  assert.deepEqual(artifactsIn('nonsense'), [])
})

test('finds the artifacts of a whole chat, the latest last', () => {
  const same = (args: object, result: object): object[] => used(args, result).map((item) => ({ ...item, call_id: 'same' }))
  assert.deepEqual(artifactsAfter([
    same({ method: 'create' }, ok(A, 'List')), undefined, same({ method: 'create' }, ok(B, 'Map')), same({ method: 'update', id: A }, ok(A, 'Better list'))
  ]).map((one) => one.title), ['Map', 'Better list'])
  assert.deepEqual(artifactsAfter([used({ method: 'delete', id: B }, { status: 'success', id: B })], artifactsAfter([used({ method: 'create' }, ok(B, 'Map'))])), [])
})

test('tells artifacts from pages that only the browser can show', () => {
  const page = (href: unknown) => openedPage({ href }, 'https://ai.example/webui', 'chat')
  assert.deepEqual(page(`/artifacts/${A}`), { artifact: A })
  assert.deepEqual(page('/notes/n1?page=2'), { url: 'https://ai.example/webui/notes/n1?page=2', label: 'note' })
  assert.deepEqual(page('/canvases/c1'), { url: 'https://ai.example/webui/canvases/c1', label: 'canvas' })
  assert.deepEqual(page('/tasks'), { url: 'https://ai.example/webui/tasks', label: 'page' })
  assert.deepEqual(page('https://elsewhere.example/x'), { url: 'https://elsewhere.example/x', label: 'elsewhere.example' })
  // Nothing to go by, or nothing to open: then the chat on the web page.
  for (const odd of [undefined, 5, '//evil.example', '/\\evil.example', 'javascript:alert(1)', 'file:///etc/passwd']) {
    assert.deepEqual(page(odd), { url: 'https://ai.example/webui/c/chat', label: 'chat' }, String(odd))
  }
  assert.equal(openedPage(null, 'https://ai.example'), null)
})

test('says why there are no artifacts', () => {
  const why = (version: string, features: object, user: object = {}) =>
    whyNoArtifacts({ name: 'x', version, features: { ...features } }, { id: '', name: '', email: '', role: 'user', ...user })
  assert.match(why('0.14.0', {})!, /too old.*0\.14\.1.*0\.14\.0/)
  assert.match(why('0.9.6', {})!, /too old/)
  assert.equal(why('0.14.3', {}), null, 'the server gets to answer for itself')
  assert.equal(why('1.0.0', { enable_artifacts: true }), null)
  assert.match(why('0.14.3', { enable_artifacts: false })!, /turned off/)
  const barred = { permissions: { features: { artifacts: false } } }
  assert.match(why('0.14.3', { enable_artifacts: true }, barred)!, /isn't allowed/)
  assert.equal(why('0.14.3', { enable_artifacts: true }, { ...barred, role: 'admin' }), null)
})

test('remembers allowed tools without losing those of other artifacts', () => {
  const settings = { ui: { artifactTools: { [B]: ['x'] }, theme: 'dark' } }
  assert.deepEqual(settingsWithTools(settings, A, [{ name: 'y', read_only: true }]), { ui: { artifactTools: { [B]: ['x'], [A]: ['y'] } } })
  assert.deepEqual(settingsWithoutTools({ ui: { artifactTools: { [B]: ['x'], [A]: ['y'] } } }, A), { ui: { artifactTools: { [B]: ['x'] } } })
  assert.deepEqual(settingsWithoutTools(null, A), { ui: { artifactTools: {} } })
})

// ------------------------------------------------------- with a server

const TOOLS = [{ name: 'read', read_only: true }, { name: 'write', read_only: false }]

async function setUp(options: Parameters<typeof signIn>[1] = {}) {
  const server = new FakeServer()
  server.instant = false
  const store = await signIn(server, { features: { enable_artifacts: true }, ...options })
  const view = server.artifactView
  const shown = () => store.getState().artifact
  return {
    server, store, view, shown,
    /** Opens one, and lets its page connect. */
    async open(artifact: SavedArtifact, page = 1) {
      await store.openArtifact(artifact.id)
      view.emit({ key: view.key, type: 'connect', page })
      await until('the page to connect', () => view.told.some((m) => m.type === 'connected' && m.page === page))
    },
    say(data: Record<string, unknown>, page = 1) { view.emit({ key: view.key, type: 'message', page, data }) },
    result: (id: number) => until('a result', () => view.told.some((m) => m.type === 'result' && m.id === id))
      .then(() => view.told.find((m) => m.type === 'result' && m.id === id)),
    /** Asks something in a new chat and returns the reply that is being written. */
    async ask() {
      const key = store.getState().current
      await store.send(key, 'Make a list', [])
      await until('the reply to begin', () => server.asked.length)
      const { id: messageId, chat_id: _ } = server.asked.at(-1)
      await until('the chat', () => store.getState().open[key]!.id)
      return { key, messageId, chatId: store.getState().open[key]!.id! }
    }
  }
}
const opened = (chatId: string, messageId: string, href: string) => ({ events: [{ chat_id: chatId, message_id: messageId, data: { type: 'chat:tab:open', data: { href } } }] })

test('a reply opens its artifact once, and only in the chat that is on the screen', async () => {
  const { server, store, shown, ask } = await setUp()
  const list = server.addArtifact('Packing list')
  const { messageId, chatId } = await ask()
  server.emit(opened(chatId, messageId, `/artifacts/${list.id}`))
  await until('the artifact', () => shown() && !shown()!.loading)
  assert.equal(shown()!.title, 'Packing list')
  store.closeArtifact()
  assert.equal(server.artifactView.shown, null)
  // It was closed on purpose, so the end of the reply doesn't bring it back.
  server.finish(chatId, messageId, { content: '', output: used({ method: 'create' }, ok(list.id, 'Packing list')) })
  await until('the end', () => !store.getState().open[store.getState().current]!.streaming)
  assert.equal(shown(), null)

  store.startNewChat()
  server.emit(opened(chatId, messageId, `/artifacts/${list.id}`))
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(shown(), null, 'another chat is on the screen')
  await store.openChat(chatId)
  assert.equal(shown(), null, 'opening an old chat opens nothing')
  await store.openArtifact(list.id)
  store.startNewChat()
  assert.equal(shown(), null, 'it goes with its chat')
})

test('without live events the artifact opens when the reply is done', async () => {
  const { server, shown, ask } = await setUp({ live: null })
  const list = server.addArtifact('Packing list')
  const { messageId, chatId } = await ask()
  server.finish(chatId, messageId, { content: '', output: used({ method: 'create' }, ok(list.id, 'Packing list')) })
  await until('the artifact', () => shown()?.id === list.id && !shown()!.loading)
})

test('other addresses become a link', async () => {
  const { server, store, shown, ask } = await setUp()
  const { messageId, chatId } = await ask()
  server.emit(opened(chatId, messageId, '/notes/n1'))
  server.emit(opened(chatId, messageId, '/notes/n1'))
  assert.deepEqual(store.getState().links[messageId], [{ url: 'http://server/notes/n1', label: 'note' }])
  assert.equal(shown(), null)
})

test('saved data goes both ways, in order, and a refused change is taken back', async () => {
  const { server, view, open, say, result } = await setUp()
  const list = server.addArtifact('List', { state: { a: 1 } })
  await open(list)
  assert.deepEqual(view.told.at(-1), { page: 1, type: 'connected', state: { a: 1 } })
  say({ type: 'set', id: 1, key: 'a', value: 2 })
  say({ type: 'set', id: 2, key: 'a', value: 3 })
  say({ type: 'set', id: 3, key: '__proto__', value: { odd: true } })
  assert.deepEqual(await result(3), { page: 1, type: 'result', id: 3, value: null })
  assert.equal(list.state.a, 3)

  const change = (client_id: string | null, changes: object): void =>
    server.emit({ events: [{ data: { type: 'artifact:state:updated', data: { id: list.id, changes, client_id } } }] })
  change('someone', { b: 5 })
  assert.deepEqual(view.told.at(-1), { page: 1, type: 'change', changes: { b: 5 } })
  const told = view.told.length
  server.emit({ events: [{ data: { type: 'artifact:state:updated', data: { id: B, changes: { b: 6 }, client_id: null } } }] })
  assert.equal(view.told.length, told, 'that was about another one')

  list.write_access = false
  say({ type: 'set', id: 4, key: 'a', value: 9 })
  assert.match((await result(4)).error, /permission/)
  assert.deepEqual(view.told.at(-2).type, 'state')
  assert.equal(view.told.at(-2).state.a, 3)
})

test('a tool call asks first, and one that changes something asks every time', async () => {
  const { server, store, view, shown, open, say, result } = await setUp()
  const calendar = server.addArtifact('Calendar', { tools: TOOLS, user: { id: 'x', name: 'Ann' } })
  const other = { [B]: ['x'] }
  server.settings = { ui: { artifactTools: other, params: { keep: 1 } } }
  const called = () => server.log.filter((line) => line.endsWith('/call')).length
  const question = (kind: string) => until(`the question ${kind}`, () => shown()?.question?.kind === kind)
  await open(calendar)

  say({ type: 'call', id: 1, name: 'write', arguments: { to: 'a' } })
  say({ type: 'call', id: 2, name: 'read' })
  await question('tools')
  assert.deepEqual(shown()!.question, { id: shown()!.question!.id, kind: 'tools', tools: TOOLS, owner: 'Ann' })
  assert.equal(called(), 0)
  store.answerArtifact(true)
  await question('call')
  assert.deepEqual(shown()!.question, { id: shown()!.question!.id, kind: 'call', name: 'write', input: '{\n  "to": "a"\n}' })
  assert.deepEqual((await result(2)).value, { called: 'read', with: {} })
  store.answerArtifact(false)
  assert.equal((await result(1)).error, 'Tool call cancelled')
  assert.deepEqual(server.settings, { ui: { artifactTools: { ...other, [calendar.id]: ['read', 'write'] }, params: { keep: 1 } } })
  assert.equal(called(), 1)

  // Allowed from now on, except for what changes something.
  await store.refreshArtifact()
  view.emit({ key: view.key, type: 'connect', page: 1 })
  say({ type: 'call', id: 3, name: 'read' })
  await result(3)
  say({ type: 'call', id: 4, name: 'write' })
  await question('call')
  store.answerArtifact(true)
  assert.deepEqual((await result(4)).value, { called: 'write', with: {} })
  say({ type: 'call', id: 5, name: 'delete_everything' })
  assert.match((await result(5)).error, /may not call "delete_everything"/)
})

test('a no stands for all tools, and closing the panel is a no', async () => {
  const { server, store, shown, open, say, result } = await setUp()
  await open(server.addArtifact('Calendar', { tools: TOOLS }))
  say({ type: 'call', id: 1, name: 'read' })
  await until('the question', () => shown()?.question)
  store.answerArtifact(false)
  assert.match((await result(1)).error, /not allowed/)
  say({ type: 'call', id: 2, name: 'write' })
  assert.match((await result(2)).error, /not allowed/)
  await store.refreshArtifact()
  say({ type: 'call', id: 3, name: 'read' })
  await until('the question', () => shown()?.question)
  store.closeArtifact()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(server.log.filter((line) => line.endsWith('/call')).length, 0)
})

test('allowed tools can be taken back, and are asked about again', async () => {
  const { server, store, shown, open, say, result } = await setUp()
  const calendar = server.addArtifact('Calendar', { tools: TOOLS })
  server.settings = { ui: { artifactTools: { [B]: ['x'] } } }
  await open(calendar)
  assert.deepEqual(shown()!.tools, TOOLS)
  assert.deepEqual(await store.toolsAllowed(), [])
  const ask = async (id: number): Promise<void> => { say({ type: 'call', id, name: 'read' }); await until('the question', () => shown()?.question?.kind === 'tools') }
  await ask(1)
  store.answerArtifact(true)
  await result(1)
  assert.deepEqual(await store.toolsAllowed(), ['read', 'write'])
  await store.forgetTools()
  assert.deepEqual(await store.toolsAllowed(), [])
  assert.deepEqual(server.settings.ui.artifactTools, { [B]: ['x'] })
  await ask(2)
  store.answerArtifact(false)
  assert.match((await result(2)).error, /not allowed/)
})

test('sites it wants are listed, and allowing one or taking that back starts it over', async () => {
  const { server, store, view, shown, open } = await setUp()
  await open(server.addArtifact('Map'))
  assert.deepEqual(shown()!.sites, [])
  const asks: Site[] = [{ name: 'a.example', choice: null }, { name: 'b.example', choice: null }]
  view.emit({ key: 'an earlier one', type: 'sites', sites: [{ name: 'old.example', choice: null }] })
  view.emit({ key: view.key, type: 'sites', sites: asks })
  await until('the sites', () => shown()!.sites.length)
  assert.deepEqual(shown()!.sites, asks)
  const { key } = view
  await store.chooseSites(['b.example'], 'blocked')
  assert.deepEqual(shown()!.sites, [asks[0], { name: 'b.example', choice: 'blocked' }])
  assert.equal(view.key, key, 'it is blocked already')
  view.sites = [{ name: 'a.example', choice: 'allowed' }]
  await store.chooseSites(['a.example'], 'allowed')
  assert.notEqual(view.key, key)
  assert.deepEqual(shown()!.sites, view.sites)
  view.sites = []
  await store.chooseSites(['a.example'], null)
  assert.deepEqual([view.chosen, shown()!.sites], [[[['b.example'], 'blocked'], [['a.example'], 'allowed'], [['a.example'], null]], []])
})

test('the button at the top opens the only artifact, or a list of several, and closes either', async () => {
  const { server, store, view, shown } = await setUp()
  const [one, two] = ['List', 'Map'].map((title) => { const { id } = server.addArtifact(title); return { id, title, opens: true } }) as [MadeArtifact, MadeArtifact]
  store.toggleArtifacts([one])
  await until('the artifact', () => shown()?.id === one.id && !shown()!.loading)
  const listed = () => [store.getState().artifactList, !!shown()]
  store.toggleArtifacts([one])
  assert.deepEqual(listed(), [false, false])
  store.toggleArtifacts([two, one])
  assert.deepEqual(listed(), [true, false])
  await store.openArtifact(two.id)
  assert.deepEqual(listed(), [false, true])
  store.listArtifacts()
  assert.deepEqual([...listed(), view.shown], [true, false, null])
  store.toggleArtifacts([two, one])
  assert.deepEqual(listed(), [false, false])
  store.listArtifacts()
  store.startNewChat()
  assert.deepEqual(listed(), [false, false], 'the list goes with its chat')
})

test('a link shows its address first', async () => {
  const { server, store, view, shown, open } = await setUp()
  await open(server.addArtifact('Calendar'))
  for (const yes of [false, true]) {
    view.emit({ key: view.key, type: 'link', url: `https://example.com/${yes}` })
    await until('the question', () => shown()?.question?.kind === 'link')
    store.answerArtifact(yes)
    await until('the answer', () => !shown()?.question)
  }
  await until('the browser', () => view.external.length)
  assert.deepEqual(view.external, ['https://example.com/true'])
})

test('follows changes on the server, and ignores news from an earlier page', async () => {
  const { server, view, shown, open } = await setUp()
  const list = server.addArtifact('List')
  await open(list)
  const first = view.key
  const updated = { events: [{ data: { type: 'artifact:updated', data: { id: list.id, version_id: 'v2' } } }] }
  list.title = 'Better list'
  server.emit(updated)
  await until('the new title', () => shown()!.title === 'Better list')
  assert.equal(view.key, first, 'a new name is no reason to start over')
  list.data = { files: [{ path: 'index.html', size: 2 }], tools: [] }
  server.emit(updated)
  await until('the new page', () => view.key !== first && !shown()!.loading)
  const told = view.told.length
  view.emit({ key: first, type: 'message', page: 1, data: { type: 'set', id: 9, key: 'a', value: 1 } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual([view.told.length, list.state], [told, {}])

  server.emit({ events: [{ data: { type: 'artifact:deleted', data: { id: list.id } } }] })
  assert.match(shown()!.problem!, /was deleted/)
  assert.equal(view.shown, null)
})

test('says plainly why an artifact cannot be shown', async () => {
  const problem = async (options: object, change: (server: FakeServer) => void = () => {}) => {
    const { server, store, shown } = await setUp(options)
    const { id } = server.addArtifact('List')
    change(server)
    await store.openArtifact(id)
    const list = await store.searchArtifacts('', 1).then(() => 'fine', (e: Error) => e.message)
    return [shown()!.problem, list] as const
  }
  for (const [options, text] of [
    [{ version: '0.13.0', features: {} }, /too old/], [{ features: { enable_artifacts: false } }, /turned off/],
    [{ user: { permissions: { features: { artifacts: false } } } }, /isn't allowed/]
  ] as const) {
    const [panel, list] = await problem(options)
    assert.match(panel!, text)
    assert.match(list, text)
  }
  assert.match((await problem({}, (server) => server.artifacts.clear()))[0]!, /was deleted/)
  const refuse = (message: string) => (server: FakeServer) => { server.broken = { request: 'GET /api/v1/artifacts/', status: 403, message } }
  assert.match((await problem({}, refuse('Artifacts is disabled')))[0]!, /turned off/)
  assert.match((await problem({}, refuse('Access prohibited')))[0]!, /don't have access/)
})

// ----------------------------------------------------- the chat it is from

test('goes by the time to tell which chats an artifact can be from', () => {
  const chat = (id: string, created_at: number, updated_at: number) => ({ id, created_at, updated_at })
  const chats = [chat('later', 9000, 9100), chat('long', 100, 9000), chat('made', 4900, 5100), chat('running', 4950, 4990), chat('before', 10, 20), chat('changed', 7900, 8100)]
  const artifact = { id: A, title: '', created_at: 5000e9, updated_at: 8000e9 }
  assert.deepEqual(chatsAround(chats, artifact), ['running', 'made', 'long', 'changed'])
  assert.deepEqual(chatsAround(chats, { id: A, title: '' }), [], 'nothing to go by')
})

/** Saves a chat whose only reply made these. */
function madeIn(server: FakeServer, title: string, artifacts: SavedArtifact[], extra: object = {}): string {
  const output = artifacts.flatMap((artifact) => used({ method: 'create' }, ok(artifact.id, artifact.title)))
  const message = (id: string, parentId: string | null, role: string, more: object) => ({ id, parentId, childrenIds: [], role, done: true, model: 'plain', timestamp: 1, ...more })
  return server.addChat(title, { created_at: 1, chat: { history: { currentId: 'a', messages: {
    q: message('q', null, 'user', { content: title }), a: message('a', 'q', 'assistant', { content: '', output }) } } }, ...extra })
}

test('an artifact from the list brings its chat along, also one that is pinned, in a section or far down', async () => {
  const { server, store, shown } = await setUp()
  const [pinned, inSection, old] = ['Pinned', 'Filed', 'Old'].map((title) => server.addArtifact(title)) as [SavedArtifact, SavedArtifact, SavedArtifact]
  const chats = [madeIn(server, 'One', [old]), madeIn(server, 'Two', [pinned], { pinned: true }), madeIn(server, 'Three', [inSection], { folder_id: server.addFolder('Trips') })]
  for (let i = 0; i < 130; i++) server.addChat(`Other ${i}`)
  const now = () => store.currentChat(store.getState())
  for (const [artifact, chat] of [[old, chats[0]], [pinned, chats[1]], [inSection, chats[2]]] as const) {
    await store.openWithChat(artifact)
    assert.deepEqual([now().id, shown()?.id, shown()?.problem, server.artifactView.shown], [chat, artifact.id, null, artifact.id])
  }
  // It is known now, so there is no need to go through the list again.
  server.log.length = 0
  await store.openWithChat(old)
  assert.equal(now().id, chats[0])
  assert.equal(server.log.some((line) => line.includes('include_pinned')), false)
  // Any other chat still closes it.
  await store.openChat(chats[1]!)
  assert.equal(shown(), null)
})

test('an artifact stays where it is if its chat is open, gone or found too late', async () => {
  const { server, store, shown } = await setUp()
  const [list, lost] = [server.addArtifact('List'), server.addArtifact('Lost')]
  const chat = madeIn(server, 'One', [list])
  const other = server.addChat('Other')
  await store.openChat(other)
  await store.openWithChat(lost)
  assert.deepEqual([store.currentChat(store.getState()).id, shown()?.id], [other, lost.id])
  assert.match(store.getState().toast!, /Couldn't find the chat/)

  // Someone who has moved on isn't taken back.
  server.slow = 'GET /api/v1/chats/?page=1&include_folders=true&include_pinned=true'
  const opening = store.openWithChat(list)
  store.startNewChat()
  const fresh = store.getState().current
  server.slow = ''
  await opening
  assert.deepEqual([store.getState().current, shown()], [fresh, null])

  await store.openChat(chat)
  server.log.length = 0
  await store.openWithChat(list)
  assert.equal(shown()?.id, list.id)
  assert.equal(server.log.some((line) => line.startsWith('GET /api/v1/chats/')), false)
})

test('an artifact from a chat in Code opens Code', async () => {
  const { server, store, shown } = await setUp({ features: { enable_artifacts: true, enable_folders: true } })
  server.machines = [{ id: 'mac', name: 'Mac' }]
  const page = server.addArtifact('Page')
  const chat = madeIn(server, 'Build it', [page], { folder_id: server.addFolder('Code') })
  const before = server.addChat('Talk')
  await store.refreshChats()
  await store.openChat(before)
  await store.openWithChat(page)
  const now = () => store.currentChat(store.getState())
  assert.deepEqual([now().id, !!now().code, shown()?.id], [chat, true, page.id])
  store.showCode(false)
  await until('the chat from before', () => now().id === before)
})

test('an artifact can be deleted by its owner or an administrator', async () => {
  const { server, store, shown } = await setUp()
  const [mine, other] = [server.addArtifact('Mine'), server.addArtifact('Other', { user: { id: 'x', name: 'Ann' } })]
  const may = (artifact: SavedArtifact) => store.mayDelete(artifact as unknown as Artifact, store.getState())
  assert.deepEqual([may(mine), may(other)], [true, false])
  assert.equal(await store.deleteArtifact(other), false)
  assert.match(store.getState().toast!, /Couldn't delete "Other"\. Only its owner/)
  assert.ok(server.artifacts.has(other.id))

  await store.openArtifact(other.id)
  assert.equal(await store.deleteArtifact(mine), true)
  assert.equal(server.artifacts.has(mine.id), false)
  assert.equal(shown()?.id, other.id, 'the one that is open stays')
  assert.equal(await store.deleteArtifact(mine), true, 'it was gone already')

  server.broken = { request: 'DELETE', status: 500, message: 'Out of order' }
  assert.equal(await store.deleteArtifact(other), false)
  assert.equal(shown()?.id, other.id)
  server.broken = null
  server.user.role = 'admin'
  store.getState().app!.user!.role = 'admin'
  assert.equal(may(other), true)
  assert.equal(await store.deleteArtifact(other), true)
  assert.equal(shown(), null)
})
