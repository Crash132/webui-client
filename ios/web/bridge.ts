import type { LiveEvent } from '../../src/shared/native'
import { errorMessage } from '../../src/shared/errors'
import { formAround } from '../../src/shared/form'
import { imageFile } from '../../src/shared/images'
import { SseParser } from '../../src/shared/sse'
import { DEFAULT_SETTINGS, type AppBridge, type AppState, type ChatEvent, type Live, type Reply, type Settings, type SignInResult } from '../../src/shared/types'
import { serverCandidates } from '../../src/shared/url'
import { readCertificate, type Untrusted } from './certificate'

/**
 * `window.app` for the iPhone: what src/preload/index.ts is on the desktop, with Swift at the other end.
 *
 * Swift keeps the sign-in and talks to the server. What an answer means is worked out on this side wherever the
 * desktop has shared code for that, so there is only one version of it. `AppBridge` makes the type check fail when the
 * desktop gets a call that isn't here.
 */

/** Something went wrong in Swift. `body` is what the server said about it, if it said anything. */
interface Failure { status: number; message: string; body?: string; certificate?: Untrusted }

type Answer = { ok: true; value: any } | ({ ok: false } & Failure)

declare global {
  interface Window {
    webkit: { messageHandlers: { yavlo: { postMessage(message: { call: string; args: unknown[] }): Promise<Answer> } } }
    /** How Swift reports news. */
    hearNative(channel: Channel, value: unknown): Promise<void> | void
  }
}

const parse = (text: string): unknown => {
  try { return text ? JSON.parse(text) : null } catch { return text }
}

const explain = ({ status, message, body }: Failure): string =>
  body === undefined ? message : errorMessage(parse(body), `The server returned an error (${status}).`)

class NativeError extends Error {
  constructor(readonly failure: Failure) { super(explain(failure)) }
}

/** Calls Swift; see `answer` in ios/Yavlo/Bridge.swift. */
async function native(call: string, ...args: unknown[]): Promise<any> {
  const answer = await window.webkit.messageHandlers.yavlo.postMessage({ call, args })
  if (!answer.ok) throw new NativeError(answer)
  return answer.value
}

async function reply<T>(run: () => Promise<T>): Promise<Reply<T>> {
  try {
    return { ok: true, data: await run() }
  } catch (e) {
    return { ok: false, status: e instanceof NativeError ? e.failure.status : 0, message: e instanceof Error ? e.message : String(e) }
  }
}

/** For calls that say how they went in a `status`. */
const orError = <T>(result: Promise<T>): Promise<T | { status: 'error'; message: string }> =>
  result.catch((e: Error) => ({ status: 'error', message: e.message }))

// -------------------------------------------------------------------- news

type Channel = 'piece' | 'live' | 'away' | 'back' | 'signed-out'

const handlers = new Map<Channel, Set<(value: any) => void>>()

const listen = <T>(channel: Channel) => (handler: (value: T) => void): (() => void) => {
  const all = handlers.get(channel) ?? new Set()
  handlers.set(channel, all.add(handler))
  return () => all.delete(handler)
}

/** Ends the time that someone spends in another app. iOS doesn't tell the page itself about that. */
let comeBack: (() => void) | undefined

window.hearNative = (channel, value) => {
  handlers.get(channel)?.forEach((handler) => handler(value))
  // Until this is answered, iOS lets the page go on; see `tell` in ios/Yavlo/Screen.swift.
  if (channel === 'away') return new Promise((resolve) => { comeBack = resolve })
}

listen('back')(() => {
  comeBack?.()
  comeBack = undefined
  window.dispatchEvent(new Event('focus')) // The interface catches up with what happened in the meantime.
})
/** What the interface goes by before it sends a notification. To WebKit, a page without a cursor in it isn't in use. */
document.hasFocus = () => !comeBack

/** For news that iOS has no source of. */
const never = () => () => {}

// ----------------------------------------------------------------- replies

/** A part of a reply from an older server: some of its event stream, all of an answer that isn't one, or the end. */
interface Piece { id: string; text?: string; whole?: string; end?: null | Failure }

const streams = new Map<string, SseParser>()
const chatHandlers = new Set<(event: ChatEvent) => void>()
const tellChat = (event: ChatEvent): void => chatHandlers.forEach((handler) => handler(event))

listen<Piece>('piece')(({ id, text, whole, end }) => {
  const parser = streams.get(id)
  if (!parser) return // Stopped.
  const payloads = [...(text ? parser.push(text) : []), ...(end === undefined ? [] : parser.end())].filter((payload) => payload.trim() !== '[DONE]')
  const events = [...(whole === undefined ? [] : [parse(whole)]),
    // Anything else is a comment or there to keep the connection open.
    ...payloads.flatMap((payload) => { try { return [JSON.parse(payload) as unknown] } catch { return [] } })]
  if (events.length) tellChat({ id, type: 'data', events })
  if (end === undefined) return
  streams.delete(id)
  tellChat(end ? { id, type: 'error', message: explain(end) } : { id, type: 'done' })
})

/** News from the live connection. Of an event there is only the text, a list of its name and what it says. */
interface LiveNews { id?: string | null; events?: { text: string; ack?: number }[] }

const readLive = ({ id, events }: LiveNews): Live => ({
  ...(id === undefined ? {} : { id }),
  ...(events && { events: events.flatMap(({ text, ack }) => {
    const [name, event] = parse(text) as [string, LiveEvent | undefined]
    return name === 'events' && event?.data?.type ? [ack === undefined ? event : { ...event, ack }] : []
  }) })
})

// ---------------------------------------------------------------- settings

/** What was changed from the defaults. Swift only keeps it. */
let changed: Partial<Settings> = {}
/** On this keyboard, the return key makes a new line in every other app too. */
const settings = (): Settings => ({ ...DEFAULT_SETTINGS, sendWithEnter: false, ...changed })

// ------------------------------------------------------------------- files

/** As the text that Swift gets a file in. */
const base64 = (data: Blob): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve((reader.result as string).split(',')[1] ?? '')
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(data)
})

/** A large file goes to Swift in parts, or it would take up several times its size in memory. */
const PART = 4 << 20

/** Offers a file to other apps. Resolves to whether anything came of it. */
const share = async (name: string, extension: string, content: BlobPart): Promise<boolean> =>
  native('share', `${name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim().slice(0, 60) || 'Yavlo'}.${extension}`, await base64(new Blob([content])))

// ------------------------------------------------------------- not yet here

/** See the steps in ios/README.md. */
const notYet = (what: string): string => `${what} in the iPhone app yet.`
const refuse = (what: string) => async (): Promise<{ ok: false; status: number; message: string }> => ({ ok: false, status: 0, message: notYet(what) })
const nothing = (): void => {}

const bridge: AppBridge = {
  async state(): Promise<AppState> {
    const { version, serverUrl, server, user, problem, settings: saved, liveId } = await native('state')
    changed = JSON.parse(saved)
    return {
      version, serverUrl, server, user, problem: problem && explain(problem), settings: settings(),
      platform: 'ios', updates: { state: 'unsupported' }, liveId
    }
  },
  async connect(url) {
    const candidates = serverCandidates(url)
    if (!candidates.length) return { status: 'error', message: "That doesn't look like a server address. Try something like http://192.168.1.20:3000." }
    return orError(native('connect', candidates).catch((e) => {
      if (!(e instanceof NativeError) || !e.failure.certificate) throw e
      return { status: 'certificate', certificate: readCertificate(e.failure.certificate) }
    }))
  },
  trustCertificate: (host, fingerprint) => native('trustCertificate', host, fingerprint),
  signIn: (credentials) => orError<SignInResult>(native('signIn', credentials)),
  verifyCode: (code, recovery) => orError<SignInResult>(native('verifyCode', code.trim(), recovery)),
  browserSignIn: () => orError<SignInResult>(native('browserSignIn')),
  cancelBrowserSignIn: () => native('cancelBrowserSignIn'),
  signOut: () => native('signOut'),
  request: <T>(method: string, path: string, body?: unknown) =>
    reply(async () => parse(await native('request', method, path, body === undefined ? null : JSON.stringify(body))) as T),
  dataUrl: (path) => reply(() => native('dataUrl', path)),
  upload: <T>(name: string, type: string, bytes: ArrayBuffer, read: boolean) => reply(async () => {
    const id = crypto.randomUUID()
    const form = formAround(name, type)
    const body = new Blob([form.before, bytes, form.after])
    for (let at = 0; at < body.size; at += PART) await native('addToUpload', id, await base64(body.slice(at, at + PART)))
    return parse(await native('upload', id, `/api/v1/files/${read ? '' : '?process=false'}`, form.type)) as T
  }),
  async setSettings(patch) {
    changed = { ...changed, ...Object.fromEntries(Object.entries(patch).filter(([key]) => key in DEFAULT_SETTINGS)) }
    await native('saveSettings', JSON.stringify(changed))
    const isRefused = patch.notifyWhenDone && !(await native('askToNotify'))
    return { settings: settings(), ...(isRefused && { error: 'To finish, turn on notifications for Yavlo in the Settings app.' }) }
  },
  openExternal: (url) => void native('openExternal', url),
  saveText: (name, text) => share(name.replace(/\.md$/, ''), 'md', text),
  /** There is no right-click to wait for, so this brings up everything that can be done with the picture. */
  pointAtImage(address, name) {
    const file = imageFile(address, name)
    if (file) void share(file.name.slice(0, -file.extension.length - 1), file.extension, file.bytes as Uint8Array<ArrayBuffer>)
  },
  notify: (title, body) => void native('notify', title, body),
  onSignedOut: listen<string>('signed-out'),

  startChat(id, body) {
    streams.set(id, new SseParser())
    void native('startChat', id, JSON.stringify(body))
  },
  stopChat(id) {
    streams.delete(id)
    void native('stopChat', id)
  },
  onChat(handler) {
    chatHandlers.add(handler)
    return () => chatHandlers.delete(handler)
  },
  answerLive: (ack, value) => void native('answerLive', ack, JSON.stringify(value ?? null)),
  declineLive: (ack) => void native('declineLive', ack),
  onLive: (handler) => listen<LiveNews>('live')((news) => handler(readLive(news))),

  // Step 6: artifacts
  openArtifact: refuse("Artifacts aren't"),
  placeArtifact: nothing,
  pictureArtifact: async () => null,
  tellArtifact: nothing,
  chooseSites: async () => {},
  printArtifact: refuse("Printing isn't"),
  saveArtifact: refuse("Saving artifacts isn't"),
  closeArtifact: nothing,
  onArtifact: never,

  // Only on the desktop: pictures of the screen, the window for quick questions, its own updates, and menus.
  captureScreen: async () => ({ ok: true, data: null }),
  sizeQuick: nothing,
  hideQuick: nothing,
  handOver: nothing,
  onHandOver: never,
  onSettings: never,
  checkForUpdates: async () => {},
  installUpdate: nothing,
  onUpdates: never,
  onCommand: never
}

window.app = bridge
