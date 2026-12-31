import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as controls from '../src/shared/controls.ts'
import { FakeServer, signIn, until } from './lib/server.ts'

/** As /api/models gives them; see public_model_params in the server's utils/models.py. */
const effort = {
  label: 'Thinking', description: 'How long it thinks', default: 'medium',
  options: { low: { label: 'Quick' }, medium: { label: 'Normal' }, high: { label: 'Long' } }
}
const model = (id: string, model_controls?: object, extra: object = {}): any => ({ id, name: id, info: { params: { model_controls }, meta: {} }, ...extra })

const thinker = async (): Promise<{ server: FakeServer; app: Awaited<ReturnType<typeof signIn>> }> => {
  const server = new FakeServer()
  server.models = [model('thinker', { effort }), model('plain')]
  server.settings = { ui: { theme: 'dark', params: { temperature: 0.4, model_controls: { other: { x: 'y' } } } } }
  return { server, app: await signIn(server) }
}
const updates = (server: FakeServer): number => server.log.filter((r) => r === 'POST /api/v1/users/user/settings/update').length

test('controls come from the model alone', () => {
  assert.deepEqual(controls.controlsOf(model('m', { effort })), { effort: {
    display: 'menu', label: 'Thinking', description: 'How long it thinks', default: 'medium',
    options: [{ id: 'low', label: 'Quick' }, { id: 'medium', label: 'Normal' }, { id: 'high', label: 'Long' }]
  } })
  assert.equal(controls.controlsOf(model('m', { effort: { ...effort, display: 'slider' } })).effort!.display, 'slider')
  for (const none of [undefined, { id: 'm' }, model('m'), model('m', {}), model('m', { a: null, b: { options: {} } })]) {
    assert.deepEqual(controls.controlsOf(none), {})
  }
  // The web page shows none for these either.
  assert.deepEqual(controls.controlsOf(model('m', { effort }, { pipe: { type: 'pipe' } })), {})
  assert.deepEqual(controls.controlsOf(model('m', { effort }, { owner_id: 'someone' })), {})
})

test('picking, and going back to the default', () => {
  const picks = controls.withPick({ other: { x: 'y' } }, 'm', 'effort', 'high')
  assert.deepEqual(picks, { other: { x: 'y' }, m: { effort: 'high' } })
  assert.deepEqual(controls.withPick(picks, 'm', 'effort', null), { other: { x: 'y' }, m: {} }, 'as the web page leaves it')
})

test("a Default of the server's own takes the place of the app's", () => {
  // As agents have it: utils/agents/discovery.py.
  const own = { label: 'Reasoning effort', options: { low: { label: 'Low' }, high: { label: 'High' }, default: { label: 'Default' } } }
  const shown = (control: object, picks = {}): string | null => controls.shownOption({ m: picks }, 'm', 'effort', controls.controlsOf(model('m', { effort: control })).effort!)
  assert.equal(shown(own), 'default')
  assert.equal(shown(own, { effort: 'high' }), 'high')
  assert.equal(shown(own, { effort: 'gone' }), 'default')
  assert.equal(shown({ ...own, options: { ...own.options, default: {} } }), 'default', 'named after its ID')
  assert.equal(shown({ ...own, default: 'high' }), 'high', 'what the server uses comes first')
  assert.equal(shown(effort), null)
  assert.equal(shown(effort, { effort: 'low' }), 'low')
})

test('only options the server still has are sent', () => {
  const known = { m: controls.controlsOf(model('m', { effort })), n: {} }
  assert.deepEqual(controls.picksToSend({ m: { effort: 'high', gone: 'x' }, n: { effort: 'high' }, o: { effort: 'low' } }, known), { m: { effort: 'high' } })
  for (const option of ['max', 'toString']) assert.deepEqual(controls.picksToSend({ m: { effort: option } }, known), {}, option)
})

test('recognizing that an option is gone', () => {
  const text = 'Model control effort: the selected option is no longer available.'
  for (const error of [text, { content: text }, { detail: text }]) assert.equal(controls.optionGone(error), true)
  for (const error of [undefined, 'Model not found', 'Model control options cannot be applied to the fallback model.']) assert.equal(controls.optionGone(error), false)
})

test('a pick is sent under its model, and saved without losing other settings', async () => {
  const { server, app } = await thinker()
  assert.equal(app.currentChat(app.getState()).model, 'thinker')
  app.pickOption('thinker', 'effort', 'low')
  app.pickOption('thinker', 'effort', 'high')
  // Changed in the web page meanwhile.
  server.settings.ui.params.top_p = 0.9
  await app.send(app.getState().current, 'Hi', [])
  assert.deepEqual(server.asked[0].params.model_controls, { thinker: { effort: 'high' } }, 'sent even before it is saved')
  await until('the save', () => updates(server))
  assert.deepEqual(server.settings, { ui: { theme: 'dark', params: { temperature: 0.4, top_p: 0.9, model_controls: { other: { x: 'y' }, thinker: { effort: 'high' } } } } })
  assert.equal(updates(server), 1, 'a slider being dragged is one save')

  app.pickOption('thinker', 'effort', null)
  await until('the second save', () => updates(server) === 2)
  assert.deepEqual(server.settings.ui.params.model_controls.thinker, {})
  await until('the reply', () => !app.currentChat(app.getState()).streaming)
  await app.send(app.getState().current, 'Again', [])
  assert.equal('model_controls' in server.asked[1].params, false)
})

test('picks made in the web page show up when the window comes back', async () => {
  const { server, app } = await thinker()
  server.settings.ui.params.model_controls.thinker = { effort: 'low' }
  app.catchUp()
  await until('the pick', () => app.getState().picks.thinker?.effort === 'low')
})

test('a pick that cannot be saved is taken back, and settings that cannot be read are never overwritten', async () => {
  const { server, app } = await thinker()
  const before = structuredClone(server.settings)
  for (const request of ['GET /api/v1/users/user/settings', 'POST /api/v1/users/user/settings/update']) {
    server.broken = { request, status: 500, message: 'no' }
    app.pickOption('thinker', 'effort', 'high')
    assert.equal(app.getState().picks.thinker?.effort, 'high')
    await until('the undo', () => !app.getState().picks.thinker?.effort)
    assert.match(app.getState().toast!, /Couldn't save that choice/)
    assert.deepEqual(server.settings, before)
  }
})

test('an option that is gone: the models are loaded again and the message stays', async () => {
  const { server, app } = await thinker()
  app.pickOption('thinker', 'effort', 'high')
  // Right after the app has looked, so that it sends the option all the same.
  const { request } = window.app
  window.app.request = (method, path, body) => {
    if (path === '/api/chat/completions') server.models = [model('thinker', { effort: { ...effort, options: { low: { label: 'Quick' }, medium: { label: 'Normal' } } } })]
    return request(method, path, body)
  }
  const { current } = app.getState()
  const chat = () => app.currentChat(app.getState())
  await app.send(current, 'My long question', [])
  await until('the message about it', () => /back to the default/.test(app.getState().toast ?? ''))
  assert.deepEqual(app.getState().models[0]!.controls.effort!.options.map((o) => o.id), ['low', 'medium'])
  const [question, failed] = Object.values(chat().history.messages)
  assert.equal(question!.content, 'My long question')
  assert.ok(failed!.error)

  await app.answer(current, question!.id)
  await until('the reply', () => !chat().streaming)
  assert.equal(server.asked.length, 2)
  assert.equal('model_controls' in server.asked[1].params, false, 'not sent again')
  assert.equal(chat().history.messages[chat().history.currentId!]!.content, 'Done.')
})

test('servers without model controls are never sent any', async () => {
  const server = new FakeServer()
  const app = await signIn(server, { version: '0.13.5' })
  assert.deepEqual(app.getState().models[0]!.controls, {})
  await app.send(app.getState().current, 'Hi', [])
  assert.equal('model_controls' in server.asked[0].params, false)
})
