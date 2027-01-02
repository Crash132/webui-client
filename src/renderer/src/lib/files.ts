import type { Attachment } from '../../../shared/chat'

const MAX_SIDE = 2048

/** Shrinks a photo to what vision models actually look at, so messages stay quick to send. */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  let blob: Blob = file
  if (scale < 1 || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale))
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    // The camera of an iPhone saves photos as HEIC. As PNG they would be several times as large.
    blob = await canvas.convertToBlob(/^image\/(jpeg|hei[cf])$/.test(file.type) ? { type: 'image/jpeg', quality: 0.9 } : { type: 'image/png' })
  }
  bitmap.close()
  return blob
}

/** A picture inside the message itself, for chats that the server keeps no files for. */
export async function readImage(file: File): Promise<Attachment> {
  const blob = await shrink(file)
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  return { type: 'image', url, name: file.name || 'Pasted image' }
}

export const isOnlyHere = ({ type, url }: Attachment): boolean => type === 'image' && !!url?.startsWith('data:')

/** A picture of the screen, which stays on this computer until the message is sent. See `makeReady`. */
export function keepHere(name: string, png: Uint8Array): Attachment {
  let text = ''
  // All at once would be too many arguments.
  for (let i = 0; i < png.length; i += 0x8000) text += String.fromCharCode(...png.subarray(i, i + 0x8000))
  return { type: 'image', url: `data:image/png;base64,${btoa(text)}`, name }
}

/** Gets pictures that are only on this computer ready to be sent, by uploading them if that is how the chat has them. */
export async function makeReady(files: Attachment[], uploads: boolean, asIs: boolean): Promise<Attachment[]> {
  return Promise.all(files.map((file) => {
    if (!isOnlyHere(file)) return file
    const [head, data] = file.url!.split(',') as [string, string]
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const picture = new File([bytes], file.name ?? '', { type: /^data:([^;]+)/.exec(head)?.[1] ?? 'image/png' })
    return uploads ? uploadImage(picture, asIs) : readImage(picture)
  }))
}
export const anyOnlyHere = (files: Attachment[]): boolean => files.some(isOnlyHere)

/**
 * A picture as a file on the server, like the web page sends it. Only then does the model get an ID to hand to its
 * tools, such as the one that edits images. An agent gets it whole (`asIs`), as a file on its machine.
 */
export async function uploadImage(file: File, asIs: boolean): Promise<Attachment> {
  const name = file.name || 'Pasted image.png'
  const blob = asIs ? file : await shrink(file)
  const reply = await window.app.upload<{ id: string }>(name, blob.type, await blob.arrayBuffer(), false)
  if (!reply.ok) throw new Error(reply.message)
  // The web page needs the content type to find the picture.
  return { type: 'image', id: reply.data.id, url: reply.data.id, name, content_type: blob.type }
}

/** Uploads a document and waits until the server has read it, for as long as it is `wanted`. */
export async function uploadDocument(file: File, wanted: () => boolean): Promise<Attachment> {
  const reply = await window.app.upload<any>(file.name, file.type, await file.arrayBuffer(), true)
  if (!reply.ok) throw new Error(reply.message)
  const id: string = reply.data.id
  // Older servers finish reading before they answer. They don't report a status, only what went wrong.
  let { status, error } = (reply.data.error ? { status: 'failed', error: reply.data.error } : reply.data.data ?? {}) as { status?: string; error?: string }
  for (let wait = 400; status === 'pending'; wait = Math.min(wait * 1.4, 3000)) {
    await new Promise((resolve) => setTimeout(resolve, wait))
    if (!wanted()) throw new Error('This file was taken out again.')
    const check = await window.app.request<{ status: string; error?: string }>('GET', `/api/v1/files/${id}/process/status`)
    if (!check.ok) throw new Error(check.message)
    ;({ status, error } = check.data)
  }
  if (status === 'failed') throw new Error(error || "The server couldn't read this file.")
  return { type: 'file', id, url: id, name: reply.data.filename ?? file.name, size: file.size, status: 'uploaded' }
}
