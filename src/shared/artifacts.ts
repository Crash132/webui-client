import { textOf } from './chat.ts'
import type { Item } from './native.ts'
import type { ServerConfig, User } from './types.ts'

/**
 * Artifacts are pages and small apps that a model saved on the server (Open WebUI 0.14.1 and later). They are
 * written by a model, and anyone who may edit one can change it, so nothing in them is trusted.
 */

export interface ArtifactTool { name: string; read_only: boolean }

/** The parts of an artifact this app uses. */
export interface Artifact {
  id: string
  title: string
  user_id?: string
  user?: { name?: string } | null
  /** Both in nanoseconds. */
  created_at?: number
  updated_at?: number
  version_id?: string
  data?: unknown
}

/**
 * Why an artifact can never connect to a site: it is on the person's own network, the connection wouldn't be
 * encrypted, it is their Open WebUI server, the artifact has tools, a proxy keeps us from finding out where the name
 * leads, or the name makes no sense.
 */
export type Never = 'network' | 'plain' | 'server' | 'tools' | 'proxy' | 'odd'

/** A site that an artifact wanted to connect to, and what the person said about it, if anything. */
export interface Site { name: string; choice: 'allowed' | 'blocked' | null; never?: Never }

/** One that a reply made, changed or opened. */
export interface MadeArtifact {
  id: string
  title: string
  /** Whether the model wanted it shown beside the chat. */
  opens: boolean
}

export const isArtifactId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id)

const parse = (json: unknown): Record<string, unknown> => {
  if (typeof json === 'string') try { json = JSON.parse(json) } catch { return {} }
  return json && typeof json === 'object' ? json as Record<string, unknown> : {}
}

/** The artifacts in a reply, from the saved results of its tools. Ones it deleted again are left out. */
export const artifactsIn = (output: unknown): MadeArtifact[] => artifactsAfter([output])

/** The artifacts in several replies, the latest last. `before` are those of earlier ones. */
export function artifactsAfter(outputs: unknown[], before: MadeArtifact[] = []): MadeArtifact[] {
  const made = new Map(before.map((artifact) => [artifact.id, artifact]))
  for (const output of outputs) collect(output, made)
  return [...made.values()]
}

function collect(output: unknown, made: Map<string, MadeArtifact>): void {
  const items = (Array.isArray(output) ? output : []).filter((item): item is Item => !!item && typeof item === 'object')
  const results = new Map(items.filter((item) => item.type === 'function_call_output').map((item) => [item.call_id, item]))
  for (const item of items) {
    if (item.type !== 'function_call' || item.name !== 'manage_artifact') continue
    const { method, open } = parse(item.arguments)
    const { status, id, title } = parse(textOf(results.get(item.call_id ?? item.id)?.output))
    if (status !== 'success' || !isArtifactId(id)) continue
    if (method === 'delete') made.delete(id)
    // Reading one is nothing to show, unless it was meant to be.
    else if (method !== 'view' || open === true) {
      const before = made.get(id)
      made.delete(id) // So that it goes to the end.
      made.set(id, {
        id, title: typeof title === 'string' && title.trim() ? title : before?.title ?? 'Artifact',
        opens: open !== false || !!before?.opens
      })
    }
  }
}

/** Whether a reply in a chat, as the server saved it, made or changed an artifact. */
export const cameFrom = (chat: any, id: string): boolean =>
  Object.values<any>(chat?.history?.messages ?? {}).some((message) => artifactsIn(message?.output).some((artifact) => artifact.id === id))

/** A chat reaches from its start to its last message, both in seconds. */
interface Span { id: string; created_at?: number; updated_at: number }

/** While a reply is written, a chat's last message is the question before it. */
const LONGEST_REPLY = 3600

/** Whether something in a chat may have happened at a time or later. */
export const goesOnAfter = (chat: Span, nanoseconds: number): boolean => chat.updated_at + LONGEST_REPLY >= nanoseconds / 1e9

/**
 * The server doesn't save which chat an artifact is from, but its reply is in that chat. These are the chats it can
 * be in, going by the time: first where the artifact may have been made, then where it was last changed. Of
 * several, the one that had only just begun is the likeliest.
 */
export function chatsAround(chats: Span[], { created_at: made, updated_at: changed }: Artifact): string[] {
  const at = (time = NaN): string[] => chats.filter((chat) => (chat.created_at ?? 0) <= time / 1e9 && goesOnAfter(chat, time))
    .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0)).map((chat) => chat.id)
  return [...new Set([...at(made), ...at(changed)])]
}

/** What the server asks to have opened beside the chat: an artifact, or something that only the web page can show. */
export type Opened = { artifact: string } | { url: string; label: string }

const PAGES: Record<string, string> = { notes: 'note', canvases: 'canvas', artifacts: 'artifact' }

/** Reads a `chat:tab:open` event. Without an address the web page can still show what was meant, in the chat itself. */
export function openedPage(data: unknown, server: string, chatId?: string): Opened | null {
  const href = parse(data).href
  if (typeof href === 'string' && /^https?:\/\//i.test(href) && URL.canParse(href)) return { url: href, label: new URL(href).hostname }
  if (typeof href === 'string' && /^\/(?![/\\])/.test(href) && URL.canParse(server + href)) {
    const [, kind = '', id] = /^\/([^/?#]+)(?:\/([^/?#]+))?/.exec(href) ?? []
    if (kind === 'artifacts' && isArtifactId(id)) return { artifact: id }
    return { url: server + href, label: PAGES[kind] ?? 'page' }
  }
  return chatId ? { url: `${server}/c/${encodeURIComponent(chatId)}`, label: 'chat' } : null
}

const SINCE = [0, 14, 1]

/** Why there are no artifacts for this person on this server, as far as the server has said. */
export function whyNoArtifacts(config: ServerConfig | undefined, user: User | null | undefined): string | null {
  if (!config) return null
  const on = config.features.enable_artifacts
  if (on === undefined) {
    const version = config.version.split('.').map((part) => parseInt(part, 10) || 0)
    const at = SINCE.findIndex((part, i) => part !== (version[i] ?? 0))
    if (at >= 0 && (version[at] ?? 0) < SINCE[at]!) return `This server is too old for artifacts. They need Open WebUI ${SINCE.join('.')} or newer, and it has ${config.version}.`
  }
  if (on === false) return 'Artifacts are turned off on this server. An administrator can turn them on.'
  if (user && user.role !== 'admin' && user.permissions?.features?.artifacts === false) {
    return "Your account isn't allowed to use artifacts on this server. An administrator can change that."
  }
  return null
}

/** What to say when the server refuses. */
export function artifactProblem(status: number, message: string): string {
  if (status === 404) return "This artifact was deleted, or it isn't on this server."
  if (status === 403) {
    return /disabled/i.test(message) ? 'Artifacts are turned off on this server, or for your account. An administrator can change that.'
      : "You don't have access to this artifact any more."
  }
  return message
}

/** The tools of an artifact that this person has allowed before, as the web page keeps them. */
export const allowedTools = (settings: any, id: string): string[] => {
  const names = settings?.ui?.artifactTools?.[id]
  return Array.isArray(names) ? names.map(String) : []
}

/** The change that remembers them. The server replaces each part of `ui` as a whole, so the others go along. */
export const settingsWithTools = (settings: any, id: string, tools: ArtifactTool[]): object =>
  ({ ui: { artifactTools: { ...settings?.ui?.artifactTools, [id]: tools.map((tool) => tool.name) } } })

/** The change that forgets them, so that the artifact has to ask again. */
export function settingsWithoutTools(settings: any, id: string): object {
  const { [id]: _, ...others } = settings?.ui?.artifactTools ?? {}
  return { ui: { artifactTools: others } }
}
