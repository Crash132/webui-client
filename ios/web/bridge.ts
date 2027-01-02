import type { LiveEvent } from '../../src/shared/native'
import { formAround } from '../../src/shared/form'
import { imageFile } from '../../src/shared/images'
import { SseParser } from '../../src/shared/sse'
import { DEFAULT_SETTINGS, type AppBridge, type AppState, type ChatEvent, type Live, type Settings, type SignInResult } from '../../src/shared/types'
import { serverCandidates } from '../../src/shared/url'
import { artifacts } from './artifacts'
import { readCertificate } from './certificate'
import { explain, isAway, listen, native, NativeError, parse, reply, request, type Failure } from './native'

/**
 * `window.app` for the iPhone: what src/preload/index.ts is on the desktop, with Swift at the other end.
 *
 * Swift keeps the sign-in and talks to the server. What an answer means is worked out on this side wherever the
 * desktop has shared code for that, so there is only one version of it. `AppBridge` makes the type check fail when the
 * desktop gets a call that isn't here.
 */

/** For calls that say how they went in a `status`. */
const orError = <T>(result: Promise<T>): Promise<T | { status: 'error'; message: string }> =>
  result.catch((e: Error) => ({ status: 'error', message: e.message }))

// The interface goes by these to tell whether someone is here. To WebKit, they are about whether the page has a cursor in it.
document.hasFocus = () => !isAway()
for (const type of ['focus', 'blur']) addEventListener(type, (e) => { if (e.isTrusted && e.target === window) e.stopImmediatePropagation() }, true)

/** For news that iOS has no source of. */
const never = () => () => {}
const nothing = (): void => {}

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

/**
 * Pictures that someone copied, which iOS has no way to paste into a box for text. Swift offers it while the cursor is in
 * the one for messages. From here on, it goes as on a computer.
 */
for (const type of ['focusin', 'focusout']) addEventListener(type, ({ target }) =>
  void native('allowPictures', type === 'focusin' && (target as Element).matches('.composer textarea')))

listen<{ data: string; type: string }>('picture')(({ data, type }) => {
  const clipboardData = new DataTransfer()
  clipboardData.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], type.replace('/', '.'), { type }))
  document.activeElement?.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
})

/** A large file goes to Swift in parts, or it would take up several times its size in memory. */
const PART = 4 << 20

const fileName = (name: string, extension: string): string =>
  `${name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim().slice(0, 60) || 'Yavlo'}.${extension}`

/** Offers a file to other apps. Resolves to whether anything came of it. */
const share = async (name: string, extension: string, content: BlobPart): Promise<boolean> =>
  native('share', fileName(name, extension), await base64(new Blob([content])))

// ------------------------------------------------------------------- calls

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
  request: <T>(method: string, path: string, body?: unknown) => reply(() => request<T>(method, path, body)),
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

  ...artifacts(fileName),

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
