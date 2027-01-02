import assert from 'node:assert/strict'
import { test } from 'node:test'
import { uploadDocument, uploadImage } from '../src/renderer/src/lib/files.ts'

const file = new File(['x'], 'notes.pdf', { type: 'application/pdf' })

/** A server that answers an upload with this, and then with one status after another. */
function serverWith(uploaded: object, ...statuses: object[]): string[] {
  const asked: string[] = []
  Object.assign(globalThis, { window: { app: {
    upload: async () => ({ ok: true, data: { id: 'f1', filename: 'notes.pdf', ...uploaded } }),
    request: async (_method: string, path: string) => { asked.push(path); return { ok: true, data: statuses.length > 1 ? statuses.shift() : statuses[0] } }
  } } })
  return asked
}

test('a document that could not be read is not attached', async () => {
  serverWith({ data: { status: 'failed', error: 'The file is empty' } })
  await assert.rejects(uploadDocument(file, () => true), /The file is empty/)
  serverWith({ data: { status: 'failed' } })
  await assert.rejects(uploadDocument(file, () => true), /couldn't read this file/)
  // As in 0.6.
  serverWith({ error: 'No text found' })
  await assert.rejects(uploadDocument(file, () => true), /No text found/)
  serverWith({ data: { status: 'pending' } }, { status: 'failed', error: 'Broken' })
  await assert.rejects(uploadDocument(file, () => true), /Broken/)
})

test('a document that was read is attached', async () => {
  for (const data of [undefined, {}, { status: 'completed' }]) {
    const asked = serverWith({ data })
    assert.equal((await uploadDocument(file, () => true)).id, 'f1')
    assert.deepEqual(asked, [])
  }
  const asked = serverWith({ data: { status: 'pending' } }, { status: 'pending' }, { status: 'completed' })
  assert.equal((await uploadDocument(file, () => true)).id, 'f1')
  assert.equal(asked.length, 2)
})

test('nobody asks about a document that was taken out again', { timeout: 10_000 }, async () => {
  const asked = serverWith({ data: { status: 'pending' } }, { status: 'pending' })
  let wanted = true
  const upload = uploadDocument(file, () => wanted)
  setTimeout(() => { wanted = false }, 500)
  await assert.rejects(upload)
  assert.equal(asked.length, 1)
})

test('a photo goes out as a JPEG and no larger than models look at, and what may be see-through as a PNG', async () => {
  const sent: string[] = []
  Object.assign(globalThis, {
    window: { app: { upload: async () => ({ ok: true, data: { id: 'f1' } }) } },
    createImageBitmap: async (file: File) => ({ width: file.size, height: file.size / 2, close() {} }),
    OffscreenCanvas: class {
      constructor(width: number, height: number) { sent.push(`${width} × ${height}`) }
      getContext() { return { drawImage() {} } }
      async convertToBlob({ type }: { type: string }) { return new Blob([], { type }) }
    }
  })
  const send = async (type: string, size: number): Promise<string> => `${(await uploadImage(new File(['x'.repeat(size)], 'picture', { type }), false)).content_type} ${sent.pop() ?? 'as it is'}`
  assert.equal(await send('image/heic', 4096), 'image/jpeg 2048 × 1024')
  assert.equal(await send('image/heic', 1000), 'image/jpeg 1000 × 500')
  assert.equal(await send('image/jpeg', 4096), 'image/jpeg 2048 × 1024')
  assert.equal(await send('image/jpeg', 1000), 'image/jpeg as it is')
  assert.equal(await send('image/webp', 4096), 'image/png 2048 × 1024')
  assert.equal(await send('image/tiff', 1000), 'image/png 1000 × 500')
})
