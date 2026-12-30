import { Fetch } from 'engine.io-client'
import { io, type Socket } from 'socket.io-client'
import type { Live } from '../shared/types'
import type { LiveEvent } from '../shared/native'

type Request = (url: string, init: RequestInit) => Promise<Response>

/**
 * Socket.IO over the app's own requests, so its proxy settings and trusted certificates apply here too.
 * Node's WebSocket knows about neither.
 */
const transportOver = (request: Request) => class extends Fetch {
  private abort = new AbortController()

  override doPoll(): void {
    this.call().then((text) => this.onData(text)).catch((e) => this.failed('read', e))
  }

  override doWrite(data: string, done: () => void): void {
    this.call(data).then(done).catch((e) => this.failed('write', e))
  }

  override doClose(): void {
    super.doClose()
    // The goodbye goes out on its own; the request that was waiting for news is of no more use.
    this.abort.abort()
  }

  private async call(data?: string): Promise<string> {
    const response = await request((this as unknown as { uri(): string }).uri(), data === undefined
      ? { signal: this.abort.signal }
      : { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: data, signal: AbortSignal.timeout(30_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.text()
  }

  private failed(what: string, e: unknown): void {
    if (!this.abort.signal.aborted) this.onError(`fetch ${what} error`, e as never)
  }
}

/** The standing connection on which the server reports what replies are doing. */
export class LiveConnection {
  /** The server's name for the connection, once it knows who we are. */
  id: string | null = null
  emit: (news: Live) => void = () => {}

  private socket: Socket | null = null
  private url = ''
  private timer?: ReturnType<typeof setInterval>
  private pending: LiveEvent[] = []
  private flushing?: ReturnType<typeof setTimeout>
  private waiting = new Map<number, (value: unknown) => void>()
  private asked = 0
  private artifact: string | null = null

  constructor(private request: Request, private token: () => Promise<string>) {}

  start(server: string): void {
    if (this.socket && this.url === server) return this.renew()
    this.stop()
    this.url = server
    const { origin, pathname } = new URL(server)
    const socket = io(origin, {
      path: `${pathname.replace(/\/$/, '')}/ws/socket.io`,
      transports: [transportOver(this.request)],
      forceNew: true,
      reconnectionDelayMax: 15_000,
      auth: (send) => { this.token().then((token) => send({ token }), () => send({})) }
    })
    this.socket = socket
    socket.on('connect', () => this.renew())
    socket.on('disconnect', (reason) => {
      this.setId(null)
      // The server hangs up when a sign-in runs out, and Socket.IO takes that as final.
      if (reason === 'io server disconnect') setTimeout(() => { if (this.socket === socket) socket.connect() }, 2000)
    })
    socket.on('events', (event: LiveEvent, answer?: (value: unknown) => void) => {
      if (!event?.data?.type) return
      if (answer) {
        event = { ...event, ack: ++this.asked }
        this.waiting.set(event.ack!, answer)
      }
      this.pending.push(event)
      // Words can arrive hundreds of times a second; the window needs far fewer updates.
      this.flushing ??= setTimeout(() => this.flush(), 40)
    })
    // Keeps us listed as connected, and the sign-in from running out.
    this.timer = setInterval(() => {
      if (!socket.connected) return
      socket.emit('heartbeat', {})
      if (this.id) void this.token().catch(() => {})
      else this.renew()
    }, 25_000)
  }

  /** Gives the server the current token. Only counts as connected once it has accepted that. */
  renew(): void {
    const { socket } = this
    if (!socket?.connected) return
    this.token().then((token) => socket === this.socket && socket.emit('user-join', { auth: { token } }, (user: { id?: string } | null) => {
      if (socket === this.socket && socket.connected) this.setId(user?.id ? socket.id ?? null : null)
    }), () => {})
  }

  answer(ack: number, value: unknown): void {
    this.waiting.get(ack)?.(value)
    this.waiting.delete(ack)
  }

  /** Asks for news about one artifact, or about none. */
  watch(artifact: string | null): void {
    if (this.artifact === artifact) return
    if (this.artifact) this.socket?.emit('artifact:leave', { artifact_id: this.artifact })
    this.artifact = artifact
    this.join()
  }

  /** The server forgets this whenever the connection breaks. */
  private join(): void {
    if (this.artifact && this.id) this.socket?.emit('artifact:join', { artifact_id: this.artifact })
  }

  stop(): void {
    clearInterval(this.timer)
    const { socket } = this
    this.socket = null
    socket?.disconnect()
    this.waiting.clear()
    this.setId(null)
  }

  private flush(): void {
    clearTimeout(this.flushing)
    this.flushing = undefined
    if (!this.pending.length) return
    const events = this.pending
    this.pending = []
    this.emit({ events })
  }

  private setId(id: string | null): void {
    if (this.id === id) return
    this.flush()
    this.id = id
    this.join()
    this.emit({ id })
  }
}
