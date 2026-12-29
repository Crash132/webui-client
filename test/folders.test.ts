import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as folders from '../src/shared/folders.ts'
import { FakeServer, signIn, until, type Store } from './lib/server.ts'

const on = { features: { enable_folders: true } }
const titles = (items: { title: string }[] | undefined): string[] => (items ?? []).map((item) => item.title)
const names = (app: Store): string[] | undefined => app.getState().folders?.map((f) => f.name)
const has = (server: FakeServer, start: string): string[] => server.log.filter((r) => r.startsWith(start))
/** The chats in a section as the sidebar shows them. */
const inSection = (app: Store, id: string): string[] => titles(app.getState().folderChats[id]?.items)

/** Two sections, one open and one closed, with a chat in each, one in neither, and a pinned one in the open one. */
async function sections(options: object = {}) {
  const server = new FakeServer()
  const work = server.addFolder('Work', { is_expanded: true })
  const home = server.addFolder('Home')
  const loose = server.addChat('Loose')
  const report = server.addChat('Report', { folder_id: work })
  const garden = server.addChat('Garden', { folder_id: home })
  const pinned = server.addChat('Pinned', { folder_id: work, pinned: true })
  return { server, work, home, loose, report, garden, pinned, app: await signIn(server, { ...on, ...options }) }
}

const folder = (id: string, name: string, parent_id: string | null = null): folders.Folder =>
  ({ id, name, parent_id, user_id: 'me', is_expanded: true, write_access: true })

test('folders become sections, with the ones inside them', () => {
  const shape = (sections: folders.Section[]): unknown[] => sections.map((s) => (s.sections.length ? [s.name, shape(s.sections)] : s.name))
  assert.deepEqual(shape(folders.sectionsOf([
    folder('1', 'part 10'), folder('2', 'Part 9'), folder('3', 'Inside', '1'), folder('4', 'Deeper', '3'), folder('5', 'Shared', 'not here')
  ])), ['Part 9', ['part 10', [['Inside', ['Deeper']]]], 'Shared'])
  // Never seen from the server, but it mustn't hang the app or lose a folder.
  const loop = folders.flatten(folders.sectionsOf([folder('1', 'A', '2'), folder('2', 'B', '1'), folder('3', 'C', '3'), folder('4', 'D', '1')]))
  assert.deepEqual(loop.map(({ section }) => section.id).sort(), ['1', '2', '3', '4'])
})

test('when to have sections', () => {
  const server = (version: string, enable_folders: unknown = true) => ({ version, features: { enable_folders } })
  const user = (folders?: boolean, role = 'user') => ({ role, permissions: { features: (folders === undefined ? {} : { folders }) as Record<string, boolean> } })
  assert.equal(folders.hasFolders(server('0.14.3'), user(true)), true)
  assert.equal(folders.hasFolders(server('0.14.3'), user()), true)
  assert.equal(folders.hasFolders(server('0.14.3'), user(false)), false)
  assert.equal(folders.hasFolders(server('0.14.3'), user(false, 'admin')), true)
  assert.equal(folders.hasFolders(server('0.14.3', false), user(true, 'admin')), false)
  assert.equal(folders.hasFolders(server('0.6.36'), user(true, 'admin')), false, 'it would delete the chats with the folder')
  assert.equal(folders.hasFolders(undefined, user(true)), false)
})

test('a chat in a section is not among the others, and pinned chats stay under Pinned', async () => {
  const { app, work, home } = await sections()
  const { chats, pinned, folderChats } = app.getState()
  assert.deepEqual(names(app), ['Work', 'Home'])
  assert.deepEqual(titles(chats), ['Loose'])
  assert.deepEqual(titles(pinned), ['Pinned'])
  // The sidebar leaves out the pinned one here.
  assert.deepEqual(inSection(app, work), ['Pinned', 'Report'])
  assert.equal(folderChats[home], undefined, 'closed, so not loaded')
})

test('without sections, every chat is in the main list', async (t) => {
  const everything = ['Garden', 'Report', 'Loose']
  const cases: [string, object][] = [
    ['turned off', { features: { enable_folders: false } }],
    ['no permission', { user: { permissions: { features: { folders: false } } } }],
    ['an older server', { version: '0.6.36' }]
  ]
  for (const [name, options] of cases) {
    await t.test(name, async () => {
      const { app, server } = await sections(options)
      assert.equal(app.getState().folders, null)
      assert.deepEqual(titles(app.getState().chats), everything)
      assert.deepEqual(titles(app.getState().pinned), ['Pinned'])
      assert.deepEqual(has(server, 'GET /api/v1/folders'), [])
    })
  }
  await t.test('refused by the server, also later on', async () => {
    const { app, server } = await sections()
    server.foldersOn = false
    await app.refreshChats()
    assert.equal(app.getState().folders, null)
    assert.deepEqual(titles(app.getState().chats), everything)
    server.foldersOn = true
    await app.refreshChats()
    assert.deepEqual(titles(app.getState().chats), ['Loose'])
  })
  await t.test('but they stay through a hiccup', async () => {
    const { app, server } = await sections()
    server.broken = { request: 'GET /api/v1/folders/', status: 500, message: 'Oops' }
    await app.refreshChats()
    assert.deepEqual(names(app), ['Work', 'Home'])
    assert.deepEqual(titles(app.getState().chats), ['Loose'])
  })
})

test('deleting a section never deletes chats', async (t) => {
  await t.test('they go back to the others', async () => {
    const { app, server, work, pinned } = await sections()
    const before = [...server.chats.keys()]
    await app.deleteSection(work)
    assert.deepEqual(has(server, 'DELETE'), [`DELETE /api/v1/folders/${work}?delete_contents=false`])
    assert.deepEqual([...server.chats.keys()], before)
    assert.deepEqual(names(app), ['Home'])
    assert.deepEqual(titles(app.getState().chats), ['Report', 'Loose'])
    assert.equal(server.chats.get(pinned)!.pinned, true)
  })
  await t.test('also those in the sections inside it', async () => {
    const { app, server, work } = await sections()
    const inner = server.addFolder('Inner', { parent_id: work })
    server.addChat('Deep', { folder_id: server.addFolder('Innermost', { parent_id: inner }) })
    await app.refreshChats()
    const before = server.chats.size
    await app.deleteSection(work)
    assert.equal(server.chats.size, before)
    assert.deepEqual(names(app), ['Home'])
    assert.deepEqual(titles(app.getState().chats), ['Deep', 'Report', 'Loose'])
  })
  await t.test('whatever the section is called or its ID looks like', () => {
    for (const id of ['a', 'a?delete_contents=true', 'a&delete_contents=true#', '../x']) {
      const url = new URL(folders.deleteFolderPath(id), 'http://server')
      assert.deepEqual([...url.searchParams], [['delete_contents', 'false']])
      assert.equal(url.pathname, `/api/v1/folders/${encodeURIComponent(id)}`)
      assert.equal(url.hash, '')
    }
  })
  await t.test('and if it fails, everything stays', async () => {
    const { app, server, work } = await sections()
    server.broken = { request: 'DELETE', status: 500, message: 'Oops' }
    await app.deleteSection(work)
    assert.match(app.getState().toast!, /Couldn't delete the section\. Oops/)
    assert.deepEqual(names(app), ['Work', 'Home'])
    assert.deepEqual(inSection(app, work), ['Pinned', 'Report'])
  })
})

test('adding and renaming sections', async () => {
  const { app, server, work } = await sections()
  await app.createSection('  Travel ')
  assert.deepEqual(names(app), ['Work', 'Home', 'Travel'])
  await app.createSection(' ')
  assert.equal(server.folders.size, 3)
  await app.createSection('Travel')
  assert.match(app.getState().toast!, /Folder already exists/)
  await app.renameSection(work, 'Job')
  assert.equal(server.folders.get(work)!.name, 'Job')
  assert.deepEqual(names(app), ['Job', 'Home', 'Travel'])
})

test('open and closed are kept on the server', async (t) => {
  await t.test('the last click counts', async () => {
    const { app, server, home, work } = await sections()
    const clicks = [app.toggleSection(home), app.toggleSection(home), app.toggleSection(home), app.toggleSection(work)]
    assert.equal(app.getState().folders!.find((f) => f.id === home)!.is_expanded, true, 'shown at once')
    await Promise.all(clicks)
    assert.equal(server.folders.get(home)!.is_expanded, true)
    assert.equal(server.folders.get(work)!.is_expanded, false)
    assert.deepEqual(inSection(app, home), ['Garden'])
  })
  await t.test("except for someone else's, which stay as they were left here", async () => {
    const server = new FakeServer()
    const shared = server.addFolder('Shared', { user_id: 'someone', write_access: false })
    server.addChat('Mine', { folder_id: shared })
    const app = await signIn(server, on)
    await app.toggleSection(shared)
    await app.refreshChats()
    assert.equal(app.getState().folders![0]!.is_expanded, true)
    assert.deepEqual(inSection(app, shared), ['Mine'])
  })
  await t.test('and what is inside a closed one is not loaded', async () => {
    const { app, server, work } = await sections()
    const inner = server.addFolder('Inner', { parent_id: work, is_expanded: true })
    server.addChat('Deep', { folder_id: inner })
    await app.refreshChats()
    assert.deepEqual(inSection(app, inner), ['Deep'])
    await app.toggleSection(work)
    assert.equal(app.getState().folderChats[inner], undefined)
  })
})

test('moving chats', async (t) => {
  await t.test('in, across and out', async () => {
    const { app, server, work, home, loose } = await sections()
    const moving = app.moveChat(loose, work)
    assert.deepEqual(titles(app.getState().chats), [], 'shown at once')
    assert.deepEqual(inSection(app, work), ['Pinned', 'Report', 'Loose'])
    await moving
    assert.equal(server.chats.get(loose)!.folder_id, work)
    assert.deepEqual(titles(app.getState().chats), [])
    assert.deepEqual(inSection(app, work), ['Pinned', 'Report', 'Loose'])

    await app.moveChat(loose, home)
    assert.equal(app.getState().toast, 'The chat is in "Home".', 'closed, so it is out of sight')
    assert.deepEqual(inSection(app, work), ['Pinned', 'Report'])

    await app.moveChat(loose, null)
    assert.equal(server.chats.get(loose)!.folder_id, null)
    assert.deepEqual(titles(app.getState().chats), ['Loose'])
  })
  await t.test('a pinned chat stays under Pinned', async () => {
    const { app, server, home, pinned } = await sections()
    await app.moveChat(pinned, home)
    assert.equal(server.chats.get(pinned)!.folder_id, home)
    assert.deepEqual(titles(app.getState().pinned), ['Pinned'])
    assert.match(app.getState().toast!, /stays under Pinned/)
    assert.equal(await app.folderOf(pinned), home)
    await app.togglePin(pinned)
    await app.toggleSection(home)
    assert.deepEqual(titles(app.getState().pinned), [])
    assert.deepEqual(inSection(app, home), ['Pinned', 'Garden'])
  })
  await t.test('two in a row, with a list still on its way', async () => {
    const { app, server, work, home, loose, report } = await sections()
    void app.refreshChats()
    await Promise.all([app.moveChat(loose, work), app.moveChat(report, home), app.moveChat(loose, null)])
    assert.deepEqual([server.chats.get(loose)!.folder_id, server.chats.get(report)!.folder_id], [null, home])
    assert.deepEqual(titles(app.getState().chats), ['Loose'])
    assert.deepEqual(inSection(app, work), ['Pinned'])
  })
  await t.test('goes back if it fails', async () => {
    const { app, server, work, loose } = await sections()
    server.broken = { request: `POST /api/v1/chats/${loose}/folder`, status: 500, message: 'Oops' }
    await app.moveChat(loose, work)
    assert.match(app.getState().toast!, /Couldn't move the chat\. Oops/)
    assert.deepEqual(titles(app.getState().chats), ['Loose'])
    assert.deepEqual(inSection(app, work), ['Pinned', 'Report'])
  })
})

test('a reply that is being written goes on when its chat is moved', async () => {
  const { app, server, work, home } = await sections()
  server.instant = false
  const key = app.getState().current
  await app.send(key, 'Hi', [])
  const chat = () => app.getState().open[key]!
  const id = chat().id!
  const { messageId } = chat().streaming!
  const say = (sequence: number, text: string): void => server.emit({ events: [{ chat_id: id, message_id: messageId, data: {
    type: 'response.output_text.delta', data: { output_index: 0, content_index: 0, delta: text, sequence_number: sequence }
  } }] } as never)
  for (const folder of [work, home, null]) {
    await app.moveChat(id, folder)
    assert.equal(chat().streaming?.messageId, messageId, 'still followed')
    assert.equal(app.getState().current, key)
  }
  say(1, 'Hel')
  await app.moveChat(id, work)
  await app.deleteSection(work)
  assert.equal(chat().streaming?.messageId, messageId)
  server.finish(id, messageId, { content: 'Hello.' })
  await until('the end of the reply', () => !chat().streaming)
  assert.equal(chat().history.messages[messageId]!.content, 'Hello.')
  assert.equal(server.asked.length, 1)
})

test('starting a chat in a section', async (t) => {
  await t.test('the server puts it there from the start', async () => {
    const { app, server, work } = await sections()
    app.startNewChat(false, work)
    const key = app.getState().current
    assert.equal(app.sectionFor(app.currentChat(app.getState()), app.getState())?.name, 'Work')
    await app.send(key, 'First', [])
    await until('the reply', () => !app.getState().open[key]!.streaming)
    assert.equal(server.asked[0].folder_id, work)
    const { id } = app.getState().open[key]!
    assert.equal(server.chats.get(id!)!.folder_id, work)
    await app.refreshChats()
    assert.deepEqual(inSection(app, work), ['First', 'Pinned', 'Report'])
    assert.deepEqual(titles(app.getState().chats), ['Loose'])
    // It may be moved in the web page, so from now on the server knows best.
    await app.send(key, 'Second', [])
    assert.equal('folder_id' in server.asked[1], false)
  })
  await t.test('other new chats are in none', async () => {
    const { app, server, work } = await sections()
    app.startNewChat(false, work)
    app.startNewChat()
    await app.send(app.getState().current, 'Hi', [])
    assert.equal('folder_id' in server.asked[0], false)
  })
  await t.test('if it was deleted in the web page, the message is still sent', async () => {
    const { app, server, work } = await sections()
    app.startNewChat(false, work)
    server.folders.delete(work)
    const key = app.getState().current
    await app.send(key, 'Hi', [])
    await until('the reply', () => !app.getState().open[key]!.streaming)
    assert.equal(server.asked.length, 1)
    assert.equal(server.chats.get(app.getState().open[key]!.id!)!.folder_id, null)
    assert.equal(Object.values(app.getState().open[key]!.history.messages).some((m) => m.error), false)
    assert.equal(app.getState().toast, `"Work" is gone, so this chat isn't in a section.`)
  })
  await t.test('also if the server could not start a reply', async () => {
    const { app, server, work } = await sections()
    app.startNewChat(false, work)
    server.broken = { request: 'POST /api/chat/completions', status: 400, message: 'No such model' }
    const key = app.getState().current
    await app.send(key, 'Hi', [])
    await until('the save', () => app.getState().open[key]!.id)
    assert.equal(server.chats.get(app.getState().open[key]!.id!)!.folder_id, work)
  })
})

test('search, opening and renaming reach chats in sections', async () => {
  const { app, server, work, garden, report } = await sections()
  assert.deepEqual(titles(await app.searchChats('garden')), ['Garden'], 'in a closed section')
  await app.openChat(garden)
  assert.equal(app.currentChat(app.getState()).title, 'Garden')
  await app.renameChat(report, 'Annual report')
  assert.equal(server.chats.get(report)!.folder_id, work)
  assert.deepEqual(inSection(app, work), ['Pinned', 'Annual report'])
})

test('a long section loads bit by bit, and stays loaded', async () => {
  const { app, server, work } = await sections()
  for (let i = 0; i < 25; i++) server.addChat(`Chat ${i}`, { folder_id: work })
  await app.refreshChats()
  assert.equal(inSection(app, work).length, 10)
  await app.loadMoreInSection(work)
  assert.equal(inSection(app, work).length, 20)
  await app.refreshChats()
  assert.equal(inSection(app, work).length, 20)
  await app.loadMoreInSection(work)
  assert.equal(inSection(app, work).length, 27)
  assert.equal(app.getState().folderChats[work]!.more, false)

  server.broken = { request: `GET /api/v1/chats/folder/${work}`, status: 500, message: 'Oops' }
  await app.refreshChats()
  assert.equal(inSection(app, work).length, 27)
  assert.equal(app.getState().folderChats[work]!.error, 'Oops')
  assert.deepEqual(titles(app.getState().chats), ['Loose'])
  server.broken = null
  await app.loadMoreInSection(work)
  assert.equal(app.getState().folderChats[work]!.error, undefined)
})
