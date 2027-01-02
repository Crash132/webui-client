/**
 * Runs in an artifact's own page before anything of its own does (ios/Yavlo/Artifact.swift). Its web view does without much
 * of what browsers have, because that is the only way to keep a page from making calls, which could carry something off.
 * This stands in for the parts that many artifacts can't even begin without. Swift gets this file as it is.
 */

/** iOS has no way to hear of this by itself. */
window.print = () => void dispatchEvent(new Event('yavlo:print'))

window.FileReader ??= class extends EventTarget {
  static readonly EMPTY = 0
  static readonly LOADING = 1
  static readonly DONE = 2
  readonly EMPTY = 0
  readonly LOADING = 1
  readonly DONE = 2
  readyState = 0
  result: unknown = null
  error: unknown = null
  #turn = 0

  constructor() {
    super()
    for (const type of ['loadstart', 'progress', 'load', 'loadend', 'error', 'abort']) {
      this.addEventListener(type, (event) => (this as any)[`on${type}`]?.(event))
    }
  }

  #tell(type: string, size: number): void { this.dispatchEvent(new ProgressEvent(type, { lengthComputable: true, loaded: size, total: size })) }

  #read(file: Blob, as: (bytes: ArrayBuffer) => unknown): void {
    if (this.readyState === 1) throw new DOMException('It is still reading.', 'InvalidStateError')
    const turn = ++this.#turn
    Object.assign(this, { readyState: 1, result: null, error: null })
    const end = (type: string, more: object): void => {
      if (turn !== this.#turn) return
      Object.assign(this, { readyState: 2, ...more })
      if (type === 'load') this.#tell('progress', file.size)
      this.#tell(type, file.size)
      if (this.readyState === 2) this.#tell('loadend', file.size)
    }
    file.arrayBuffer().then((bytes) => end('load', { result: as(bytes) })).catch((error) => end('error', { error }))
    queueMicrotask(() => { if (turn === this.#turn) this.#tell('loadstart', 0) })
  }

  readAsArrayBuffer(file: Blob): void { this.#read(file, (bytes) => bytes) }
  readAsText(file: Blob, encoding = 'utf-8'): void { this.#read(file, (bytes) => new TextDecoder(encoding).decode(bytes)) }
  readAsBinaryString(file: Blob): void { this.#read(file, binary) }
  readAsDataURL(file: Blob): void {
    this.#read(file, (bytes) => `data:${file.type || 'application/octet-stream'};base64,${btoa(binary(bytes))}`)
  }

  abort(): void {
    if (this.readyState !== 1) return
    this.#turn++
    Object.assign(this, { readyState: 2, result: null })
    this.#tell('abort', 0)
    this.#tell('loadend', 0)
  }
} as unknown as typeof FileReader

function binary(bytes: ArrayBuffer): string {
  const all = new Uint8Array(bytes)
  let text = ''
  for (let at = 0; at < all.length; at += 1 << 15) text += String.fromCharCode(...all.subarray(at, at + (1 << 15)))
  return text
}

/** Without sound, a game should at least go on. Everything that is asked of this works, and does nothing. */
const silence = (): any => {
  const began = performance.now()
  const nothing: any = new Proxy(function () {}, {
    get: (_, name) => name === Symbol.toPrimitive ? () => 0 : name === 'then' ? undefined : name === 'currentTime' ? (performance.now() - began) / 1000
      : name === 'state' ? 'running' : name === 'sampleRate' ? 44100 : name === 'length' ? 0 : nothing,
    set: () => true,
    apply: () => nothing,
    construct: () => nothing
  })
  return nothing
}
for (const name of ['AudioContext', 'webkitAudioContext', 'OfflineAudioContext']) {
  if (!(name in window)) Object.defineProperty(window, name, { value: function () { return silence() }, configurable: true, writable: true })
}
