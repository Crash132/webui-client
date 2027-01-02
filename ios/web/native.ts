import { errorMessage } from '../../src/shared/errors.ts'
import type { Reply } from '../../src/shared/types.ts'
import type { Untrusted } from './certificate.ts'

/** The way to Swift and back. ios/Yavlo/Bridge.swift is at the other end. */

/** Something went wrong in Swift. `body` is what the server said about it, if it said anything. */
export interface Failure { status: number; message: string; body?: string; certificate?: Untrusted }

type Answer = { ok: true; value: any } | ({ ok: false } & Failure)

declare global {
  interface Window {
    webkit: { messageHandlers: { yavlo: { postMessage(message: { call: string; args: unknown[] }): Promise<Answer> } } }
    /** How Swift reports news. */
    hearNative(channel: Channel, value: unknown): Promise<void> | void
  }
}

export const parse = (text: string): unknown => {
  try { return text ? JSON.parse(text) : null } catch { return text }
}

export const explain = ({ status, message, body }: Failure): string =>
  body === undefined ? message : errorMessage(parse(body), `The server returned an error (${status}).`)

export class NativeError extends Error {
  readonly failure: Failure
  constructor(failure: Failure) {
    super(explain(failure))
    this.failure = failure
  }
}

/** Calls Swift; see `answer` in ios/Yavlo/Bridge.swift. */
export async function native(call: string, ...args: unknown[]): Promise<any> {
  const answer = await window.webkit.messageHandlers.yavlo.postMessage({ call, args })
  if (!answer.ok) throw new NativeError(answer)
  return answer.value
}

/** Sends a request to the server, and reads what it answers. */
export const request = async <T>(method: string, path: string, body?: unknown): Promise<T> =>
  parse(await native('request', method, path, body === undefined ? null : JSON.stringify(body))) as T

export async function reply<T>(run: () => Promise<T>): Promise<Reply<T>> {
  try {
    return { ok: true, data: await run() }
  } catch (e) {
    return { ok: false, status: e instanceof NativeError ? e.failure.status : 0, message: e instanceof Error ? e.message : String(e) }
  }
}

// -------------------------------------------------------------------- news

type Channel = 'piece' | 'live' | 'artifact' | 'picture' | 'away' | 'back' | 'signed-out'

const handlers = new Map<Channel, Set<(value: any) => void>>()

export const listen = <T>(channel: Channel) => (handler: (value: T) => void): (() => void) => {
  const all = handlers.get(channel) ?? new Set()
  handlers.set(channel, all.add(handler))
  return () => all.delete(handler)
}

/** Ends the time that someone spends in another app. iOS doesn't tell the page itself about that. */
let comeBack: (() => void) | undefined

window.hearNative = (channel, value) => {
  handlers.get(channel)?.forEach((handler) => handler(value))
  // Until this is answered, iOS lets the page go on; see `tell` in ios/Yavlo/Screen.swift.
  if (channel !== 'away') return
  const isBack = new Promise<void>((resolve) => { comeBack = resolve })
  window.dispatchEvent(new Event('blur')) // As when someone goes to another window.
  return isBack
}

listen('back')(() => {
  comeBack?.()
  comeBack = undefined
  window.dispatchEvent(new Event('focus')) // The interface catches up with what happened in the meantime.
})

export const isAway = (): boolean => !!comeBack
