import assert from 'node:assert/strict'
import { test } from 'node:test'
import { imageFile } from '../src/shared/images.ts'
import { FakeServer, signIn } from './lib/server.ts'

const address = (type: string, ...bytes: number[]): string => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

test('a picture is saved as what it is, under its own name', () => {
  const name = (from: string, called = ''): string | undefined => imageFile(from, called)?.name
  assert.deepEqual(imageFile(address('image/png', ...PNG), 'red fox.png'), { name: 'red fox.png', extension: 'png', bytes: Uint8Array.from(PNG) })
  assert.equal(name(address('image/png', ...PNG)), 'Image.png')
  assert.equal(name(address('image/png', 0xff, 0xd8, 0xff), 'photo.PNG'), 'photo.jpg', 'the bytes count, not what it is called')
  assert.equal(name(address('application/octet-stream', ...Buffer.from('RIFF1234WEBPVP8')), 'v1.2 draft'), 'v1.2 draft.webp')
  assert.equal(name(address('image/gif', ...Buffer.from('GIF89a'))), 'Image.gif')
  assert.equal(name('data:image/svg+xml,%3Csvg%2F%3E'), 'Image.svg')
  assert.equal(Buffer.from(imageFile('data:image/svg+xml,%3Csvg%2F%3E', '')!.bytes).toString(), '<svg/>')
  assert.equal(name(address('image/png', ...PNG), 'x'.repeat(300))!.length, 104)
})

test('without contents there is nothing to save', () => {
  for (const nothing of ['', 'https://example.com/a.png', 'data:image/png;base64,', 'data:image/png;base64,%%%', 'data:']) assert.equal(imageFile(nothing, 'a'), null, nothing)
})

test('a large picture is kept whole', () => {
  const bytes = Buffer.alloc(6_000_000, 7)
  bytes.set(PNG)
  assert.ok(Buffer.from(imageFile(`data:image/png;base64,${bytes.toString('base64')}`, '')!.bytes).equals(bytes))
})

test('which chats upload their pictures', async () => {
  const uploads = async (options: object = {}, temporary = false): Promise<boolean> => {
    const app = await signIn(new FakeServer(), options)
    if (temporary) app.startNewChat(true)
    return app.uploadsPictures(app.currentChat(app.getState()), app.getState())
  }
  const user = (role: string, file_upload: boolean): object => ({ user: { role, permissions: { chat: { file_upload } } } })
  assert.equal(await uploads(), true)
  assert.equal(await uploads(user('user', true)), true)
  assert.equal(await uploads(user('admin', false)), true)
  // These still get them inside the message.
  assert.equal(await uploads(user('user', false)), false)
  assert.equal(await uploads({}, true), false)
  assert.equal(await uploads({ version: '0.13.5' }), false)
})
