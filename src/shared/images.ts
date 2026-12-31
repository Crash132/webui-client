export interface ImageFile { name: string; extension: string; bytes: Uint8Array }

/** What kind of picture this is, by how its bytes begin. What a server says about a file can be missing or wrong. */
function kindOf(bytes: Uint8Array, type: string): string {
  const text = (from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to))
  if (text(1, 4) === 'PNG') return 'png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpg'
  if (text(0, 3) === 'GIF') return 'gif'
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp'
  if (text(4, 12) === 'ftypavif') return 'avif'
  if (text(0, 2) === 'BM') return 'bmp'
  return type === 'image/svg+xml' ? 'svg' : 'png'
}

/** The file to save for a picture in the window, or null for one that isn't in a data: address. */
export function imageFile(address: string, name: string): ImageFile | null {
  const comma = address.indexOf(',')
  const [type = '', ...options] = address.slice(5, comma).split(';')
  if (!address.startsWith('data:') || comma < 0) return null
  let bytes: Uint8Array
  try {
    const data = address.slice(comma + 1)
    bytes = options.includes('base64') ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(data))
  } catch {
    return null
  }
  if (!bytes.length) return null
  const extension = kindOf(bytes, type.toLowerCase())
  const plain = name.replace(/\.(png|jpe?g|jfif|gif|webp|avif|bmp|svg)$/i, '').trim().slice(0, 100)
  return { name: `${plain || 'Image'}.${extension}`, extension, bytes }
}
