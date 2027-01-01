import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as code from '../src/shared/code.ts'
import { pendingQuestion } from '../src/shared/native.ts'
import { FakeServer, signIn, until, type Store } from './lib/server.ts'

/** As in utils/agents/discovery.py. */
const agent = (machine: string, name: string) => ({
  id: `agent:${encodeURIComponent(machine)}:${name.split('/')[0]}:${name.split('/').slice(1).join('-')}`, name, object: 'model', owned_by: 'machine',
  info: { params: { model_controls: {} }, meta: { capabilities: { web_search: false, image_generation: false } } }
})
const OTHER = 'opencode/omlx/Other'
const machine = (server: FakeServer, id: string, name: string): void => {
  server.machines.push({ id, name })
  server.agents[id] = [agent(id, OTHER), agent(id, code.CODE_MODEL)]
}

const titles = (items: { title: string }[] | undefined): string[] => (items ?? []).map((item) => item.title)
const chat = (app: Store) => app.currentChat(app.getState())
const status = (app: Store) => app.codeStatus(chat(app), app.getState())
const problem = (app: Store): string => { const now = status(app); return now.kind === 'problem' ? now.text : '' }
const listed = (app: Store): string[] => titles(app.codeChats(app.getState()).items)
const wrote = (server: FakeServer): string[] => server.log.filter((line) => !line.startsWith('GET '))

async function setUp({ machines = ['pc'], prepare = (_server: FakeServer): void => {}, ...options }: { machines?: string[]; prepare?: (server: FakeServer) => void; [key: string]: unknown } = {}) {
  const server = new FakeServer()
  for (const id of machines) machine(server, id, `${id} machine`)
  prepare(server)
  const app = await signIn(server, { features: { enable_folders: true, enable_web_search: true }, ...options })
  return { server, app }
}
async function open(app: Store): Promise<void> {
  app.showCode(true)
  await until('Code', () => status(app).kind !== 'loading')
}
async function say(app: Store, text: string): Promise<void> {
  await app.send(app.getState().current, text, [])
  await until('the reply', () => !chat(app).streaming)
}

test('a new chat in Code is set up for the machine by itself', async () => {
  const { server, app } = await setUp()
  await open(app)
  assert.deepEqual(chat(app).code, { machine: 'pc', directory: '/home/user/workspace' })
  assert.equal(app.modelOf(chat(app), app.getState())!.name, code.CODE_MODEL)
  assert.deepEqual(status(app), { kind: 'ready' })
  assert.deepEqual(wrote(server), [], 'looking changes nothing on the server')

  await say(app, 'Fix the build')
  const folder = [...server.folders.values()].find((f) => f.name === 'Code')!
  const [body] = server.asked
  assert.deepEqual([body.machine_id, body.machine_cwd, body.folder_id, body.parent_id, 'chat_id' in body], ['pc', '/home/user/workspace', folder.id, null, false])
  assert.equal(body.model, agent('pc', code.CODE_MODEL).id)
  assert.equal(body.features.web_search, false)
  const saved = server.chats.get(chat(app).id!)!
  assert.deepEqual([saved.folder_id, saved.chat.machine_id, saved.chat.working_directory], [folder.id, 'pc', '/home/user/workspace'])

  await say(app, 'And the tests')
  assert.deepEqual([server.asked[1].machine_id, server.asked[1].chat_id, 'machine_cwd' in server.asked[1]], ['pc', saved.id, false])
  assert.deepEqual(server.ran.map((run) => run.directory), ['/home/user/workspace', '/home/user/workspace'])
  assert.equal(server.log.some((line) => line.includes('/files/cwd')), false, 'the chat was there already')

  // The next one needs no choice either, and the folder is made only once.
  app.startNewChat()
  await until('the next chat', () => status(app).kind === 'ready')
  assert.notEqual(chat(app).id, saved.id)
  await say(app, 'Another task')
  assert.equal(server.chats.get(chat(app).id!)!.folder_id, folder.id)
  assert.equal(server.folders.size, 1)
  await until('the list', () => listed(app).length === 2)
})

test('chats in Code are kept out of the other list, and the other way around', async () => {
  let ids = { folder: '', inner: '', fix: '' }
  const { server, app } = await setUp({ prepare: (server) => {
    const folder = server.addFolder('Code', { is_expanded: true })
    const inner = server.addFolder('Inside', { parent_id: folder, is_expanded: true })
    server.addFolder('Work', { is_expanded: true })
    const fix = server.addChat('Fix login', { folder_id: folder })
    server.addChat('Fix pinned', { folder_id: folder, pinned: true })
    server.addChat('Fix deeper', { folder_id: inner, pinned: true })
    server.addChat('Fix dinner')
    server.addChat('Pinned recipe', { pinned: true })
    ids = { folder, inner, fix }
  } })
  const { folders, chats, pinned } = app.getState()
  assert.deepEqual(folders!.map((f) => f.name), ['Work'])
  assert.deepEqual([titles(chats), titles(pinned)], [['Fix dinner'], ['Pinned recipe']])
  assert.deepEqual(titles(await app.searchChats('fix')), ['Fix dinner'])
  assert.equal(server.log.some((line) => line.includes(ids.folder)), false, 'the list for Code is not even loaded')

  await open(app)
  await until('the list', () => listed(app).length)
  assert.deepEqual(listed(app), ['Fix deeper', 'Fix pinned', 'Fix login'])
  assert.deepEqual(titles(await app.searchChats('login')), ['Fix login'])
  assert.deepEqual(titles(await app.searchChats('dinner')), [])
  assert.deepEqual(titles(app.getState().pinned), ['Pinned recipe'], 'also after Code was opened')

  // A chat that turns out to be in Code brings its list along.
  app.showCode(false)
  assert.equal(chat(app).code, undefined)
  server.chats.get(ids.fix)!.chat.machine_id = 'pc'
  await app.openChat(ids.fix)
  assert.deepEqual(chat(app).code, { machine: 'pc', directory: '/home/user/workspace' })
})

test('a chat in a folder inside Code goes on in Code, wherever it is opened from', async () => {
  let deep = ''
  const { server, app } = await setUp({ features: { enable_folders: true, enable_artifacts: true }, prepare: (server) => {
    const inner = server.addFolder('Inside', { parent_id: server.addFolder('Code') })
    const { id } = server.addArtifact('Page')
    const output = [{ type: 'function_call', call_id: 'c', name: 'manage_artifact', arguments: '{"method":"create"}' },
      { type: 'function_call_output', call_id: 'c', output: [{ type: 'input_text', text: JSON.stringify({ status: 'success', id, title: 'Page' }) }] }]
    const model = agent('pc', OTHER).id
    const message = { childrenIds: [], done: true, timestamp: 1 }
    deep = server.addChat('Deeper', { folder_id: server.addFolder('Further in', { parent_id: inner }), created_at: 1, chat: {
      machine_id: 'pc', working_directory: '/srv/app', models: [model],
      history: { currentId: 'a', messages: {
        q: { ...message, id: 'q', parentId: null, childrenIds: ['a'], role: 'user', content: 'Make a page' },
        a: { ...message, id: 'a', parentId: 'q', role: 'assistant', content: 'Done', output, model }
      } }
    } })
  } })
  const place = { machine: 'pc', directory: '/srv/app' }
  await app.openWithChat([...server.artifacts.values()][0] as any)
  assert.deepEqual([chat(app).id, chat(app).code], [deep, place])
  await until('the machine', () => status(app).kind === 'ready')
  await say(app, 'Go on')
  assert.deepEqual([server.asked[0].machine_id, server.asked[0].model, server.asked[0].chat_id], ['pc', agent('pc', OTHER).id, deep])

  app.startNewChat()
  await until('the list', () => listed(app).includes('Deeper'))
  await app.openChat(deep)
  assert.deepEqual(chat(app).code, place)
  await app.reloadChat(app.getState().current)
  assert.deepEqual(chat(app).code, place)
})

test('the chats from all folders in Code load a page at a time, in order', async () => {
  const all: string[] = []
  const { app } = await setUp({ prepare: (server) => {
    const folder = server.addFolder('Code')
    const inner = server.addFolder('Inside', { parent_id: folder })
    // The folder inside has few, and they are older than most in the other one.
    for (let i = 0; i < 25; i++) {
      all.unshift(`Chat ${i}`)
      server.addChat(`Chat ${i}`, { folder_id: i === 2 || i === 12 ? inner : folder })
    }
  } })
  await open(app)
  await until('the list', () => listed(app).length)
  assert.deepEqual(listed(app), all.slice(0, 10), 'none with a gap above it')
  await app.loadMoreInCode()
  assert.deepEqual(listed(app), all.slice(0, 21))
  assert.equal(app.codeChats(app.getState()).more, true)
  await app.loadMoreInCode()
  assert.deepEqual(listed(app), all)
  assert.equal(app.codeChats(app.getState()).more, false)
})

test('a folder with that name elsewhere is an ordinary section', async () => {
  const { app } = await setUp({ prepare: (server) => {
    server.addFolder('Code', { user_id: 'someone' })
    const work = server.addFolder('Work')
    const inner = server.addFolder('code', { parent_id: work })
    server.addChat('Pinned there', { folder_id: inner, pinned: true })
  } })
  assert.deepEqual(app.getState().folders!.map((f) => f.name), ['Code', 'Work', 'code'])
  assert.equal(app.getState().codeFolder, null)
  assert.deepEqual(titles(app.getState().pinned), ['Pinned there'])
  await open(app)
  await say(app, 'Hi')
  assert.equal(app.getState().codeFolder!.user_id, 'me')
  assert.deepEqual(titles(app.getState().pinned), ['Pinned there'], 'the search by name would have taken it for Code')
})

test('without Code, nothing about the other chats changes', async () => {
  const { server, app } = await setUp()
  await say(app, 'Hi')
  assert.equal(server.log.some((line) => /machine|folder:|\/search/.test(line)), false)
  assert.deepEqual(['machine_id', 'machine_cwd', 'folder_id'].filter((key) => key in server.asked[0]), [])
  assert.equal(server.asked[0].model, 'plain')
})

test('a saved chat whose model is gone says which one', async () => {
  const { server, app } = await setUp()
  await open(app)
  await say(app, 'Hi')
  const id = chat(app).id!
  server.agents = { pc: [agent('pc', OTHER)] }
  await app.loadCode()
  assert.deepEqual(status(app), { kind: 'problem', text: `${code.CODE_MODEL} isn't available on pc machine.`, models: true })
  app.startNewChat()
  await app.openChat(id)
  await until('the chat', () => status(app).kind === 'problem')
  await app.answer(chat(app).key, Object.values(chat(app).history.messages).find((m) => m.role === 'user')!.id)
  assert.deepEqual([server.asked.length, chat(app).model], [1, agent('pc', code.CODE_MODEL).id])
})

test('a picture for an agent is a file on the server', async () => {
  const { app } = await setUp()
  await open(app)
  const { uploadImage } = await import('../src/renderer/src/lib/files.ts')
  // routers/files.py: a picture counts as one that couldn't be read, which doesn't matter here.
  Object.assign(window.app, { upload: async (name: string) => ({ ok: true, data: { id: 'f1', filename: name, data: { status: 'pending' } } }) })
  assert.deepEqual(await uploadImage(new File(['x'], 'screen.png', { type: 'image/png' }), true), { type: 'image', id: 'f1', url: 'f1', name: 'screen.png', content_type: 'image/png' })
})

test('there are no temporary chats in Code', async () => {
  const { app } = await setUp()
  await open(app)
  app.startNewChat(true)
  assert.deepEqual([chat(app).temporary, !!chat(app).code], [false, true])
})

test('each side goes back to the chat it had open', async () => {
  const { app } = await setUp()
  await say(app, 'Dinner')
  const dinner = chat(app).id
  await open(app)
  assert.equal(chat(app).id, null)
  const blank = chat(app).key
  app.showCode(false)
  await until('the first chat', () => chat(app).id === dinner && !chat(app).loading)
  assert.equal(chat(app).model, 'plain')
  app.startNewChat()
  assert.deepEqual([chat(app).code, chat(app).model], [undefined, 'plain'])
  app.showCode(true)
  assert.equal(chat(app).key, blank, 'with whatever was typed in it')
})

test('with several machines the choice is made once, for every computer', async () => {
  const { server, app } = await setUp({ machines: ['pc', 'studio'] })
  await open(app)
  assert.deepEqual(status(app), { kind: 'choose', gone: false })
  await app.send(app.getState().current, 'Hi', [])
  assert.deepEqual([server.asked.length, app.getState().toast], [0, 'Choose a machine for Code first.'])

  await app.chooseMachine('studio')
  assert.deepEqual(status(app), { kind: 'ready' })
  assert.equal(chat(app).code!.machine, 'studio')
  await say(app, 'Hi')
  const first = chat(app).id!
  assert.equal(server.ran[0]!.machine, 'studio')

  // The other computer.
  const other = await signIn(server, { features: { enable_folders: true } })
  await open(other)
  assert.deepEqual([status(other), chat(other).code!.machine], [{ kind: 'ready' }, 'studio'])

  // A new choice is for new chats.
  await other.chooseMachine('pc')
  await say(other, 'Hi')
  await other.openChat(first)
  await until('the chat', () => status(other).kind === 'ready')
  await say(other, 'Go on')
  assert.deepEqual(server.ran.map((run) => run.machine), ['studio', 'pc', 'studio'])
})

test('a machine that was chosen and is gone is not replaced by another', async () => {
  const { server, app } = await setUp({ prepare: (server) => { server.addFolder('Code', { machine_id: 'old', directory: '/srv' }) } })
  await open(app)
  assert.deepEqual([status(app), chat(app).code!.machine, chat(app).model], [{ kind: 'choose', gone: true }, '', ''])
  machine(server, 'old', 'Old')
  await app.loadCode()
  assert.deepEqual([status(app), chat(app).code], [{ kind: 'ready' }, { machine: 'old', directory: '/srv' }])
})

test('it says what is missing, and never uses a normal model instead', async () => {
  const { server, app } = await setUp({ machines: [] })
  const refused = async (what: RegExp) => {
    await app.loadCode()
    assert.match(problem(app), what)
    await app.send(app.getState().current, 'Hi', [])
    assert.match(app.getState().toast!, what)
    assert.deepEqual([server.asked.length, chat(app).model, Object.keys(chat(app).history.messages).length], [0, '', 0])
    await app.loadModels()
    assert.equal(chat(app).model, '')
  }
  await open(app)
  await refused(/no machine to run Code on/)
  machine(server, 'pc', 'My PC')
  server.agents = {}
  await refused(/^My PC isn't answering/)
  server.agents = { pc: [agent('pc', OTHER)] }
  await refused(/NemoChonk.* isn't available on My PC/)
  // Another one is fine if someone picks it.
  app.chooseModel(agent('pc', OTHER).id)
  assert.deepEqual(status(app), { kind: 'ready' })
  await say(app, 'Hi')
  assert.equal(server.asked[0].model, agent('pc', OTHER).id)
})

test('it says so if the server cannot do it', async () => {
  const off = await setUp({ features: { enable_folders: false } })
  await open(off.app)
  assert.match(problem(off.app), /folders are off/)
  const old = await setUp({ version: '0.9.2' })
  await open(old.app)
  assert.match(problem(old.app), /needs Open WebUI 0\.14\.3/)
  const lost = await setUp()
  lost.server.broken = { request: 'GET /api/v1/machines/', status: 404, message: 'Not Found' }
  await open(lost.app)
  assert.match(problem(lost.app), /no machines/)
  lost.server.broken = null
  await lost.app.loadCode()
  assert.deepEqual(status(lost.app), { kind: 'ready' })
  // Once it works, a hiccup doesn't get in the way.
  lost.server.broken = { request: 'GET /api/v1/machines/', status: 503, message: 'Busy' }
  await lost.app.loadCode()
  assert.deepEqual(status(lost.app), { kind: 'ready' })
})

test('a message that failed is kept in Code, and runs in the right folder later', async () => {
  const { server, app } = await setUp()
  await open(app)
  // Switched off since the app looked.
  const { agents } = server
  server.agents = {}
  await say(app, 'Fix it')
  const reply = Object.values(chat(app).history.messages).find((m) => m.role === 'assistant')!
  assert.match(JSON.stringify(reply.error), /unavailable on the selected machine/)
  await until('the save', () => chat(app).id)
  await until('the notice', () => /isn't answering/.test(problem(app)))
  const saved = server.chats.get(chat(app).id!)!
  assert.deepEqual([saved.folder_id, saved.chat.machine_id, saved.chat.working_directory], [app.getState().codeFolder!.id, 'pc', '/home/user/workspace'])

  server.agents = agents
  await app.loadCode()
  assert.deepEqual(status(app), { kind: 'ready' })
  await app.answer(chat(app).key, reply.parentId!)
  await until('the reply', () => !chat(app).streaming)
  // The server ignores `machine_cwd` by now, so the app has to take it there.
  assert.deepEqual(server.ran, [{ chat: saved.id, machine: 'pc', directory: '/home/user/workspace' }])
})

test('if the folder cannot be opened, the agent does not start somewhere else', async () => {
  const { server, app } = await setUp()
  const folder = server.addFolder('Code')
  const id = server.addChat('From the web page', { folder_id: folder })
  Object.assign(server.chats.get(id)!.chat, { machine_id: 'pc', working_directory: '/srv/app', models: [agent('pc', OTHER).id] })
  await open(app)
  await app.openChat(id)
  await until('the chat', () => status(app).kind === 'ready')
  server.broken = { request: 'POST /api/v1/machines/', status: 404, message: 'No such folder' }
  await say(app, 'Hi')
  assert.deepEqual(server.ran, [])
  assert.match(JSON.stringify(Object.values(chat(app).history.messages).map((m) => m.error)), /Couldn't open \/srv\/app on the machine\. No such folder/)
})

test('if the folder for Code is deleted meanwhile, a new one is made', async () => {
  const { server, app } = await setUp({ prepare: (server) => { server.addFolder('Code') } })
  await open(app)
  server.folders.clear()
  await say(app, 'Hi')
  const [folder] = [...server.folders.values()]
  assert.deepEqual([folder!.name, server.chats.get(chat(app).id!)!.folder_id], ['Code', folder!.id])
})

test('a section cannot take the name', async () => {
  const { server, app } = await setUp({ prepare: (server) => { server.addFolder('Work') } })
  await app.createSection('code')
  await app.renameSection(app.getState().folders![0]!.id, ' Code ')
  assert.deepEqual([wrote(server), app.getState().folders!.map((f) => f.name)], [[], ['Work']])
  assert.match(app.getState().toast!, /Pick another one/)
})

/** A pending item as utils/agents/output.py saves it. */
const pending = (call_id: string, name: string, args: object) =>
  ({ type: 'function_call', id: call_id, call_id, name, arguments: JSON.stringify(args), status: 'pending', provider_data: {} })

test('the agent can ask for approval and ask questions', async () => {
  const { server, app } = await setUp()
  server.instant = false
  await open(app)
  await app.send(app.getState().current, 'Clean up', [])
  await until('the chat', () => chat(app).id && server.asked.length)
  const id = chat(app).id!
  const messageId = server.asked[0].id
  const reply = server.chats.get(id)!.chat.history.messages[messageId]
  const shown = () => pendingQuestion(chat(app).streaming?.draft.output)
  let sequence = 0
  /** Saved first, then sent (Output.flush). */
  const ask = async (item: object): Promise<any> => {
    reply.output = [...reply.output ?? [], item]
    server.emit({ events: [{ chat_id: id, message_id: messageId, data: { type: 'chat:completion', data: { content: '', output: structuredClone(reply.output), done: false, sequence: ++sequence } } }] })
    await until('the question', shown)
    return shown()
  }

  const allow = await ask(pending('approval_1', 'agent_tool', { toolCallId: 't', status: 'pending', title: 'bash', kind: 'execute', rawInput: { command: 'rm -r build' }, locations: [] }))
  assert.deepEqual([allow.kind, allow.title, allow.detail], ['allow', 'Allow bash?', 'command: rm -r build'])
  await app.answerQuestion(messageId, allow, true)
  assert.equal(reply.output[0].agent_resolution.action, 'approve')
  reply.output[0].status = 'completed'
  reply.output.push({ type: 'function_call_output', call_id: 'approval_1', output: [] })

  const refuse = await ask(pending('approval_2', 'agent_tool', { title: 'edit', rawInput: {}, locations: [{ path: '/etc/hosts' }] }))
  assert.equal(refuse.detail, 'locations: [{"path":"/etc/hosts"}]')
  await app.answerQuestion(messageId, refuse, null)
  assert.equal(reply.output[2].agent_resolution.action, 'reject')
  reply.output[2].status = 'rejected'
  reply.output.push({ type: 'function_call_output', call_id: 'approval_2', output: [] })

  const choose = await ask(pending('approval_3', 'ask_user', { questions: [{ id: 'db', header: 'Database', question: 'Which one?', options: [{ label: 'SQLite', description: '' }] }] }))
  assert.deepEqual([choose.kind, choose.questions[0].text, choose.questions[0].options.length], ['choose', 'Which one?', 1])
  const answers = { db: { type: 'option', option_index: 0, label: 'SQLite', description: '' } }
  await app.answerQuestion(messageId, choose, answers)
  assert.deepEqual(reply.output[4].agent_resolution, { call_id: 'approval_3', action: 'answer', answers })

  server.finish(id, messageId)
  await until('the end', () => !chat(app).streaming)
})
