import { once } from 'node:events'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'

const OK = 0
const REFUSED = 2
const answer = (code: number): Buffer => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0])

/** Reads what someone sends piece by piece, however it arrives. */
class Reader {
  private waiting = Buffer.alloc(0)
  private wake = (): void => {}
  private hear = (data: Buffer): void => {
    this.waiting = Buffer.concat([this.waiting, data])
    this.wake()
  }

  constructor(private socket: Socket) {
    socket.on('data', this.hear)
    socket.on('close', () => this.wake())
  }

  async take(count: number): Promise<Buffer> {
    while (this.waiting.length < count) {
      if (this.socket.closed) throw new Error('That was all.')
      await new Promise<void>((resolve) => { this.wake = resolve })
    }
    const taken = this.waiting.subarray(0, count)
    this.waiting = this.waiting.subarray(count)
    return taken
  }

  /** Whatever is left, for someone else to go on from there. */
  stop(): Buffer {
    this.socket.pause()
    this.socket.off('data', this.hear)
    return this.waiting
  }
}

/**
 * The one way out for artifacts: a small SOCKS proxy on this computer that every connection of their session has to
 * go through, so nothing depends on having thought of each thing in a page that can make one. It gets names, not
 * addresses. `addressesOf` decides whether a name may be reached, and the connection goes to the very addresses it
 * has checked. A name that leads somewhere else the next time can't get around that.
 */
export class Gate {
  private open = new Set<Socket>()
  private port: Promise<number> | null = null

  /** `addressesOf` throws to refuse. */
  constructor(private addressesOf: (host: string, port: number) => Promise<string[]>) {}

  /** The port it listens on, which only this computer can reach. */
  start(): Promise<number> {
    return this.port ??= (async () => {
      const server = createServer((socket) => {
        this.track(socket)
        this.serve(socket).catch(() => socket.destroy())
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      server.unref()
      return (server.address() as AddressInfo).port
    })()
  }

  /** Ends every connection there is. */
  drop(): void {
    for (const socket of this.open) socket.destroy()
  }

  private track(socket: Socket): void {
    this.open.add(socket)
    socket.on('close', () => this.open.delete(socket))
    socket.on('error', () => socket.destroy())
  }

  private async serve(socket: Socket): Promise<void> {
    const reader = new Reader(socket)
    const [version, methods] = await reader.take(2) as unknown as [number, number]
    if (version !== 5) throw new Error('Not SOCKS 5.')
    await reader.take(methods)
    socket.write(Buffer.from([5, 0]))
    const [, command, , kind] = await reader.take(4) as unknown as [number, number, number, number]
    const host = kind === 3 ? (await reader.take((await reader.take(1))[0]!)).toString('latin1')
      : kind === 1 ? (await reader.take(4)).join('.')
        : (await reader.take(16)).toString('hex').match(/.{4}/g)!.join(':')
    const port = (await reader.take(2)).readUInt16BE()
    const addresses = command === 1 ? await this.addressesOf(host, port).catch(() => []) : []
    if (!addresses.length) return void socket.end(answer(REFUSED))
    if (socket.destroyed) return

    const out = connect({
      host, port, autoSelectFamily: true,
      lookup: (_host, _options, callback) => callback(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })))
    })
    this.track(out)
    out.on('close', () => socket.destroy())
    socket.on('close', () => out.destroy())
    await once(out, 'connect')
    socket.write(answer(OK))
    out.write(reader.stop())
    socket.pipe(out)
    out.pipe(socket)
  }
}
