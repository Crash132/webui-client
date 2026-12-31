import type { Attachment } from '../../../shared/chat'

const MAX_SIDE = 2048

/** Shrinks a photo to what vision models actually look at, so messages stay quick to send. */
export async function readImage(file: File): Promise<Attachment> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  let blob: Blob = file
  if (scale < 1 || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale))
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    blob = await canvas.convertToBlob(file.type === 'image/jpeg' ? { type: 'image/jpeg', quality: 0.9 } : { type: 'image/png' })
  }
  bitmap.close()
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  return { type: 'image', url, name: file.name || 'Pasted image' }
}

/** Uploads a picture as it is. The server has nothing to read in it, so there is no waiting for that. */
export async function uploadImage(file: File): Promise<Attachment> {
  const name = file.name || 'Pasted image.png'
  const reply = await window.app.upload<{ id: string }>(name, file.type, await file.arrayBuffer())
  if (!reply.ok) throw new Error(reply.message)
  return { type: 'image', id: reply.data.id, url: reply.data.id, name }
}

/** Uploads a document and waits until the server has read it. */
export async function uploadDocument(file: File): Promise<Attachment> {
  const reply = await window.app.upload<any>(file.name, file.type, await file.arrayBuffer())
  if (!reply.ok) throw new Error(reply.message)
  const id: string = reply.data.id
  let status = reply.data.data?.status as string | undefined
  // Older servers finish reading before they answer, and don't report a status.
  for (let wait = 400; status === 'pending'; wait = Math.min(wait * 1.4, 3000)) {
    await new Promise((resolve) => setTimeout(resolve, wait))
    const check = await window.app.request<{ status: string; error?: string }>('GET', `/api/v1/files/${id}/process/status`)
    if (!check.ok) throw new Error(check.message)
    status = check.data.status
    if (status === 'failed') throw new Error(check.data.error || "The server couldn't read this file.")
  }
  return { type: 'file', id, url: id, name: reply.data.filename ?? file.name, size: file.size, status: 'uploaded' }
}
