import { errorMessage } from '../../src/shared/errors'
import { DEFAULT_SETTINGS, type AppBridge, type AppState, type ChatEvent, type Reply, type Settings, type SignInResult } from '../../src/shared/types'
import { serverCandidates } from '../../src/shared/url'

/**
 * `window.app` for the iPhone: what src/preload/index.ts is on the desktop, with Swift at the other end.
 *
 * Swift keeps the sign-in and talks to the server. What an answer means is worked out on this side wherever the
 * desktop has shared code for that, so there is only one version of it. `AppBridge` makes the type check fail when the
 * desktop gets a call that isn't here.
 */

/** Something went wrong in Swift. `body` is what the server said about it, if it said anything. */
interface Failure { status: number; message: string; body?: string }

type Answer = { ok: true; value: any } | ({ ok: false } & Failure)

declare global {
  interface Window {
    webkit: { messageHandlers: { yavlo: { postMessage(message: { call: string; args: unknown[] }): Promise<Answer> } } }
    /** How Swift reports news. */
    hearNative(channel: Channel, value: unknown): void
  }
}

const parse = (text: string): unknown => {
  try { return text ? JSON.parse(text) : null } catch { return text }
}

const explain = ({ status, message, body }: Failure): string =>
  body === undefined ? message : errorMessage(parse(body), `The server returned an error (${status}).`)

class NativeError extends Error {
  readonly status: number
  constructor(failure: Failure) { super(explain(failure)); this.status = failure.status }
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
    return { ok: false, status: e instanceof NativeError ? e.status : 0, message: e instanceof Error ? e.message : String(e) }
  }
}

/** For calls that say how they went in a `status`. */
const orError = <T>(result: Promise<T>): Promise<T | { status: 'error'; message: string }> =>
  result.catch((e: Error) => ({ status: 'error', message: e.message }))

// -------------------------------------------------------------------- news

type Channel = 'chat' | 'signed-out'

const handlers = new Map<Channel, Set<(value: any) => void>>()

const listen = <T>(channel: Channel) => (handler: (value: T) => void): (() => void) => {
  const all = handlers.get(channel) ?? new Set()
  handlers.set(channel, all.add(handler))
  return () => all.delete(handler)
}

window.hearNative = (channel, value) => handlers.get(channel)?.forEach((handler) => handler(value))

/** For news that iOS has no source of. */
const never = () => () => {}

// ---------------------------------------------------------------- settings

/** What was changed from the defaults. Swift only keeps it. */
let changed: Partial<Settings> = {}
const settings = (): Settings => ({ ...DEFAULT_SETTINGS, ...changed })

// ------------------------------------------------------------- not yet here

/** The steps in ios/README.md that bring each of these. */
const notYet = (what: string): string => `${what} in the iPhone app yet.`
const refuse = (what: string) => async (): Promise<{ ok: false; status: number; message: string }> => ({ ok: false, status: 0, message: notYet(what) })
const nothing = (): void => {}

const bridge: AppBridge = {
  async state(): Promise<AppState> {
    const { version, serverUrl, server, user, problem, settings: saved } = await native('state')
    changed = JSON.parse(saved)
    return {
      version, serverUrl, server, user, problem: problem && explain(problem), settings: settings(),
      platform: 'ios', updates: { state: 'unsupported' }, liveId: null
    }
  },
  async connect(url) {
    const candidates = serverCandidates(url)
    if (!candidates.length) return { status: 'error', message: "That doesn't look like a server address. Try something like http://192.168.1.20:3000." }
    return orError(native('connect', candidates))
  },
  signIn: (credentials) => orError<SignInResult>(native('signIn', credentials)),
  verifyCode: (code, recovery) => orError<SignInResult>(native('verifyCode', code.trim(), recovery)),
  signOut: () => native('signOut'),
  request: <T>(method: string, path: string, body?: unknown) =>
    reply(async () => parse(await native('request', method, path, body === undefined ? null : JSON.stringify(body))) as T),
  dataUrl: (path) => reply(() => native('dataUrl', path)),
  async setSettings(patch) {
    changed = { ...changed, ...Object.fromEntries(Object.entries(patch).filter(([key]) => key in DEFAULT_SETTINGS)) }
    await native('saveSettings', JSON.stringify(changed))
    return { settings: settings() }
  },
  openExternal: (url) => void native('openExternal', url),
  onSignedOut: listen<string>('signed-out'),

  // Step 2: replies
  startChat: (id) => window.hearNative('chat', { id, type: 'error', message: notYet("Replies aren't") } satisfies ChatEvent),
  stopChat: nothing,
  onChat: listen<ChatEvent>('chat'),
  answerLive: nothing,
  declineLive: nothing,
  onLive: never,

  // Step 3: the other ways to connect
  trustCertificate: async () => {},
  browserSignIn: async () => ({ status: 'error', message: notYet("Signing in with the browser isn't") }),
  cancelBrowserSignIn: async () => {},

  // Step 4: files and notifications
  upload: refuse("Uploading files isn't"),
  saveText: async () => false,
  pointAtImage: nothing,
  notify: nothing,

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
