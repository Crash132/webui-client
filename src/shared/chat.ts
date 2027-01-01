import { errorMessage } from './errors.ts'
import type { Item, LiveEvent } from './native.ts'

/** One attachment, as Open WebUI stores it on a message. */
export interface Attachment {
  type: string
  id?: string
  url?: string
  name?: string
  size?: number
  content_type?: string
  [key: string]: unknown
}

export interface Source {
  source?: { id?: string; name?: string; url?: string; type?: string }
  document?: string[]
  metadata?: { source?: string; name?: string; url?: string; title?: string }[]
  /** The number the model was given for each document; only newer servers send it. */
  citation_ids?: number[]
}

/** One message in Open WebUI's saved format. Unknown fields are carried along untouched. */
export interface Message {
  id: string
  parentId: string | null
  childrenIds: string[]
  role: 'user' | 'assistant' | string
  content: string
  /** Unix seconds. */
  timestamp: number
  files?: Attachment[]
  models?: string[]
  model?: string
  modelName?: string
  done?: boolean
  error?: unknown
  sources?: Source[]
  usage?: Record<string, unknown>
  output?: unknown
  [key: string]: unknown
}

export interface History {
  currentId: string | null
  messages: Record<string, Message>
}

export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string; seconds?: number; done: boolean }
  | { kind: 'tool'; name: string; done: boolean; failed?: boolean; input?: string; result?: string }
/** What a model did on the way to its answer. */
export type Step = Exclude<Block, { kind: 'text' }>
export type Part = Extract<Block, { kind: 'text' }> | { kind: 'steps'; steps: Step[] }

export const emptyHistory = (): History => ({ currentId: null, messages: {} })

// ------------------------------------------------------------------ the tree

/** The visible conversation: from the first message down to `id`. */
export function thread(history: History, id: string | null = history.currentId): Message[] {
  const out: Message[] = []
  const seen = new Set<string>()
  let message = id ? history.messages[id] : undefined
  while (message && !seen.has(message.id)) {
    seen.add(message.id)
    out.unshift(message)
    message = message.parentId ? history.messages[message.parentId] : undefined
  }
  return out
}

/** Adds a message under its parent and makes it the current one. */
export function append(history: History, message: Message): History {
  const messages = { ...history.messages, [message.id]: message }
  const parent = message.parentId ? messages[message.parentId] : undefined
  if (parent && !parent.childrenIds?.includes(message.id)) {
    messages[parent.id] = { ...parent, childrenIds: [...(parent.childrenIds ?? []), message.id] }
  }
  return { currentId: message.id, messages }
}

/** Takes out a message that has no replies, stepping back to its parent. */
export function removeLeaf(history: History, id: string): History {
  const { [id]: gone, ...messages } = history.messages
  if (!gone) return history
  const parent = gone.parentId ? messages[gone.parentId] : undefined
  if (parent) messages[parent.id] = { ...parent, childrenIds: parent.childrenIds.filter((child) => child !== id) }
  return { currentId: history.currentId === id ? gone.parentId : history.currentId, messages }
}

export function siblings(history: History, message: Message): string[] {
  const ids = message.parentId
    ? history.messages[message.parentId]?.childrenIds ?? []
    : Object.values(history.messages).filter((m) => !m.parentId).sort((a, b) => a.timestamp - b.timestamp).map((m) => m.id)
  return ids.filter((id) => history.messages[id]?.role === message.role)
}

/** The end of the newest branch below a message. */
export function newestLeaf(history: History, id: string): string {
  const seen = new Set<string>()
  for (;;) {
    seen.add(id)
    const next = history.messages[id]?.childrenIds?.filter((c) => history.messages[c] && !seen.has(c)).at(-1)
    if (!next) return id
    id = next
  }
}

/**
 * Combines our copy with a newer one from the server, so a message sent from the web page
 * or another device is never lost when this app saves.
 */
export function mergeHistories(server: History | undefined, local: History): History {
  if (!server?.messages) return local
  const messages: Record<string, Message> = {}
  // A sent message never changes here, so where both have one, the server's is the full one.
  for (const [id, message] of Object.entries({ ...local.messages, ...server.messages })) {
    const children = [...(server.messages[id]?.childrenIds ?? []), ...(local.messages[id]?.childrenIds ?? [])]
    messages[id] = { ...message, childrenIds: [...new Set(children)] }
  }
  return { currentId: local.currentId, messages }
}

/**
 * The server's copy, on the branch that is shown here: the server only knows which one was last written to. Once it
 * has messages that are new to us, the chat went on elsewhere, and its branch counts.
 */
export function keepBranch(server: History, local: History): History {
  const { currentId } = local
  if (!currentId || !server.messages[currentId] || Object.keys(server.messages).some((id) => !local.messages[id])) return server
  return { ...server, currentId }
}

// ------------------------------------------------------------ reading content

const unescape = (text: string): string =>
  text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&')
const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const textOf = (parts: unknown): string => Array.isArray(parts)
  ? parts.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('')
  : typeof parts === 'string' ? parts : ''

/** What a tool was given, one input per line. */
export function toolInput(given: unknown): string {
  let args = given
  if (typeof args === 'string') try { args = JSON.parse(args || '{}') } catch { return String(given) }
  return args && typeof args === 'object'
    ? Object.entries(args).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('\n')
    : String(args ?? '')
}

function blocksFromOutput(output: unknown[], finished: boolean): Block[] {
  const items = output.filter((raw): raw is Item => !!raw && typeof raw === 'object')
  const results = new Map(items.filter((item) => item.type === 'function_call_output').map((item) => [item.call_id, item]))
  return items.flatMap((item, i): Block[] => {
    if (item.type === 'message') {
      const text = textOf(item.content)
      return text ? [{ kind: 'text', text }] : []
    }
    if (item.type === 'reasoning') {
      const text = textOf(item.content) || textOf(item.summary)
      const seconds = typeof item.duration === 'number' ? item.duration : undefined
      return text ? [{ kind: 'reasoning', text, seconds, done: finished || i < items.length - 1 || item.status === 'completed' }] : []
    }
    // Hidden ones are the server's own bookkeeping, not something the model chose to do.
    if (item.type === 'function_call' && !item.hidden) {
      const result = results.get(item.call_id ?? item.id)
      const failed = [item.status, result?.status].some((status) => ['failed', 'rejected', 'incomplete'].includes(status ?? ''))
      const input = toolInput(item.arguments)
      const text = textOf(result?.output)
      return [{
        kind: 'tool', name: String(item.name ?? 'tool'), done: finished || !!result,
        ...(failed ? { failed } : {}), ...(input ? { input } : {}), ...(text ? { result: text } : {})
      }]
    }
    return []
  })
}

const SPECIAL = /<details\s+type="(reasoning|tool_calls|code_interpreter)"([^>]*)>([\s\S]*?)<\/details>|<(think|thinking|reasoning)>([\s\S]*?)(?:<\/\4>|$)/g

/** Splits message text into prose, reasoning and tool use. Handles unfinished text while streaming. */
export function blocksFromText(content: string): Block[] {
  const blocks: Block[] = []
  const prose = (text: string): void => { if (text.trim()) blocks.push({ kind: 'text', text: text.replace(/^\n+/, '') }) }
  let last = 0
  for (const match of content.matchAll(SPECIAL)) {
    const [whole, details, attributes = '', inner = '', tag, thought = ''] = match
    // A tag inside a code sample is content, not structure.
    const before = content.slice(0, match.index)
    if ((before.match(/^\s*(```|~~~)/gm)?.length ?? 0) % 2 === 1 || (!details && before.endsWith('`'))) continue
    prose(content.slice(last, match.index))
    last = match.index + whole.length
    if (details === 'tool_calls') {
      blocks.push({ kind: 'tool', name: unescape(/name="([^"]*)"/.exec(attributes)?.[1] ?? 'tool'), done: !/done="false"/.test(attributes) })
    } else if (details === 'code_interpreter') {
      blocks.push({ kind: 'tool', name: 'code interpreter', done: !/done="false"/.test(attributes) })
    } else if (details) {
      const seconds = Number(/duration="(\d+)"/.exec(attributes)?.[1])
      const text = unescape(inner.replace(/<summary>[\s\S]*?<\/summary>/, '')).replace(/^> ?/gm, '').trim()
      blocks.push({ kind: 'reasoning', text, seconds: Number.isFinite(seconds) ? seconds : undefined, done: true })
    } else {
      blocks.push({ kind: 'reasoning', text: thought.trim(), done: whole.endsWith(`</${tag}>`) })
    }
  }
  prose(content.slice(last))
  return blocks
}

export function blocksOf(message: Message, finished = true): Block[] {
  if (Array.isArray(message.output) && message.output.length) {
    const blocks = blocksFromOutput(message.output, finished)
    if (blocks.some((block) => block.kind === 'text') || !message.content) return blocks
    return [...blocks, ...blocksFromText(message.content).filter((block) => block.kind === 'text')]
  }
  return blocksFromText(message.content ?? '')
}

/** Puts steps that follow each other together, so they can be shown as one line. */
export function partsOf(blocks: Block[]): Part[] {
  const parts: Part[] = []
  // A question to the person using the app is part of the conversation, so it stays in sight.
  const alone = (step: Step | undefined): boolean => step?.kind === 'tool' && step.name === 'ask_user'
  for (const block of blocks) {
    const before = parts.at(-1)
    if (block.kind === 'text') {
      // Models often write an empty line between two tool calls.
      if (block.text.trim()) parts.push(block)
    } else if (before?.kind === 'steps' && !alone(block) && !alone(before.steps[0])) before.steps.push(block)
    else parts.push({ kind: 'steps', steps: [block] })
  }
  return parts
}

export const toolName = (name: string): string => name.replace(/_/g, ' ')

export const thoughtFor = (seconds: number | undefined): string =>
  seconds ? `Thought for ${seconds} second${seconds === 1 ? '' : 's'}` : 'Thoughts'

/** One line for several finished steps, such as "Used fetch url ×17, write todos". */
export function stepsSummary(steps: Step[]): string {
  const uses = new Map<string, number>()
  let failed = 0
  let seconds = 0
  for (const step of steps) {
    if (step.kind === 'reasoning') { seconds += step.seconds ?? NaN; continue }
    uses.set(step.name, (uses.get(step.name) ?? 0) + 1)
    if (step.failed) failed++
  }
  if (!uses.size) return thoughtFor(seconds)
  const total = steps.filter((step) => step.kind === 'tool').length
  const names = [...uses].map(([name, count]) => toolName(name) + (count > 1 ? ` ×${count}` : '')).join(', ')
  return failed === total ? `Couldn't use ${names}` : `Used ${names}${failed ? ` (${failed} failed)` : ''}`
}

/** Just the answer: what gets copied, and what the model sees of its own earlier replies. */
export const plainText = (message: Message): string =>
  message.role === 'assistant'
    ? blocksOf(message).flatMap((block) => (block.kind === 'text' ? [block.text] : [])).join('\n\n').trim()
    : message.content

/** Reasoning is saved the way the web page saves it, so it shows up properly there too. */
export function withReasoning(reasoning: string, seconds: number, text: string): string {
  if (!reasoning.trim()) return text
  const quoted = escape(reasoning.trim()).split('\n').map((line) => `> ${line}`).join('\n')
  return `<details type="reasoning" done="true" duration="${seconds}">\n<summary>Thought for ${seconds} seconds</summary>\n${quoted}\n</details>\n${text}`
}

export interface Citation {
  number: number
  /** What the server tells sources apart by. */
  id: string
  name: string
  url?: string
  excerpts: string[]
}

/** What a source says, if it is something to read. Sources come from tools and models, so they can hold anything. */
const words = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : undefined

const isWebAddress = (text: string | undefined): text is string => !!text && /^https?:/.test(text) && URL.canParse(text)

/** Numbers sources the way the server did when it told the model to cite them. */
export function citations(sources: Source[] | undefined): Citation[] {
  const byId = new Map<string, Citation[]>()
  for (const item of Array.isArray(sources) ? sources : []) {
    const documents: unknown = item?.document
    const excerpts: unknown[] = Array.isArray(documents) ? documents : typeof documents === 'string' ? [documents] : []
    excerpts.forEach((excerpt, i) => {
      const meta = item.metadata?.[i]
      const name = words(item.source?.name)
      const id = words(meta?.source) ?? words(item.source?.id) ?? name ?? 'source'
      const given: unknown = item.citation_ids?.[i]
      if (!byId.has(id)) byId.set(id, [])
      const known = byId.get(id)!
      // Something that was read twice can have been given a number each time.
      let citation = Number.isInteger(given) ? known.find((c) => c.number === given) : known[0]
      if (!citation) {
        const url = [meta?.url, meta?.source, item.source?.url].map(words).find(isWebAddress)
        // Some tools give the address as the title as well.
        const title = [meta?.title, meta?.name].map(words).find((text) => text?.trim() && !/^https?:\/\//i.test(text.trim()))
        citation = {
          number: Number.isInteger(given) ? given as number : byId.size,
          id, name: title ?? ((url ? new URL(url).hostname : name) || id),
          ...(url ? { url } : {}),
          excerpts: []
        }
        known.push(citation)
      }
      const text = words(excerpt)
      if (text !== undefined) citation.excerpts.push(text)
    })
  }
  return [...byId.values()].flat().sort((a, b) => a.number - b.number)
}

// ----------------------------------------------------------------- streaming

export interface Draft {
  text: string
  reasoning: string
  /** Milliseconds timestamps, for "Thought for 4 seconds". */
  reasoningStarted?: number
  reasoningEnded?: number
  sources: Source[]
  usage?: Record<string, unknown>
  error?: unknown
  // The rest is for servers that run the reply themselves; see native.ts.
  output?: Item[]
  /** The number of the last event in `output`. */
  sequence?: number
  /** Events that can't be used until a missing one is made up for. */
  held?: LiveEvent['data'][]
  files?: Attachment[]
  ended?: boolean
}

export const emptyDraft = (): Draft => ({ text: '', reasoning: '', sources: [] })

export function applyEvents(draft: Draft, events: unknown[], now: number): Draft {
  const next = { ...draft }
  for (const raw of events) {
    const event = raw as Record<string, any> | null
    if (!event || typeof event !== 'object') continue
    if (event.error) next.error = errorMessage(event.error, 'The model returned an error.')
    if (Array.isArray(event.sources)) next.sources = [...next.sources, ...event.sources]
    if (event.usage) next.usage = event.usage
    // `message` instead of `delta` is a whole reply from a model that doesn't stream.
    const delta = event.choices?.[0]?.delta ?? event.choices?.[0]?.message
    const thought = delta?.reasoning_content ?? delta?.reasoning ?? delta?.thinking
    if (typeof thought === 'string' && thought) {
      next.reasoningStarted ??= now
      next.reasoning += thought
    }
    if (typeof delta?.content === 'string' && delta.content) {
      if (next.reasoning) next.reasoningEnded ??= now
      next.text += delta.content
    }
  }
  return next
}

export function draftContent(draft: Draft, now: number): string {
  const seconds = Math.max(1, Math.round(((draft.reasoningEnded ?? now) - (draft.reasoningStarted ?? now)) / 1000))
  return withReasoning(draft.reasoning, seconds, draft.text)
}

// ------------------------------------------------------------------ requests

export const isImage = (file: Attachment): boolean =>
  file.type === 'image' || !!file.content_type?.startsWith('image/')

export const isVideo = (file: Attachment): boolean =>
  file.type === 'video' || !!file.content_type?.startsWith('video/')

/** Where to load an attached image from: a data: URL, or an API path on the server. */
export function imageLocation(file: Attachment): string {
  const url = file.url || file.id || ''
  if (/^(data:|\/api\/)/.test(url)) return url
  if (/^https?:/.test(url)) {
    const path = /\/api\/v1\/files\/[^/]+(\/content)?/.exec(url)?.[0]
    return path ? (path.endsWith('/content') ? path : `${path}/content`) : ''
  }
  return url ? `/api/v1/files/${encodeURIComponent(url)}/content` : ''
}

export async function buildMessages(
  messages: Message[], loadImage: (file: Attachment) => Promise<string | null>
): Promise<{ role: string; content: unknown }[]> {
  const out: { role: string; content: unknown }[] = []
  for (const message of messages) {
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const text = plainText(message)
    const images = message.role === 'user' ? (message.files ?? []).filter(isImage) : []
    const urls = (await Promise.all(images.map(loadImage))).filter((url): url is string => !!url)
    if (urls.length) {
      out.push({
        role: message.role,
        content: [...(text ? [{ type: 'text', text }] : []), ...urls.map((url) => ({ type: 'image_url', image_url: { url } }))]
      })
    } else if (text) {
      out.push({ role: message.role, content: text })
    }
  }
  return out
}

/** Documents anywhere in the conversation stay available to every later question. */
export function documents(messages: Message[]): Attachment[] {
  const byId = new Map<string, Attachment>()
  for (const message of messages) {
    for (const file of message.files ?? []) {
      if (!isImage(file) && file.id) byId.set(file.id, file)
    }
  }
  return [...byId.values()]
}

// -------------------------------------------------------------------- titles

export function titleFromReply(reply: unknown): string | null {
  const text = (reply as any)?.choices?.[0]?.message?.content
  if (typeof text !== 'string') return null
  const json = /\{[\s\S]*\}/.exec(text)?.[0]
  try {
    const title = json ? JSON.parse(json).title : null
    return typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : null
  } catch {
    return null
  }
}

export function titleFromText(text: string): string {
  const line = text.trim().split('\n')[0]?.replace(/\s+/g, ' ') ?? ''
  if (!line) return 'New chat'
  if (line.length <= 60) return line
  const cut = line.slice(0, 60)
  return `${cut.slice(0, cut.lastIndexOf(' ') > 30 ? cut.lastIndexOf(' ') : 60)}…`
}
