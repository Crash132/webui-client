import { blocksOf, toolInput, type Attachment, type Draft, type Message, type Source } from './chat.ts'

/**
 * Replies on Open WebUI 0.14 and later. The server runs the whole reply itself, tools included, and writes it
 * into the saved chat. What it is up to arrives as events, separate from the request that started it.
 */

/** Whether the server has the API for that (parent_id, runs, runs/cancel). */
export const runsReplies = (version: string | undefined): boolean => since(version, 14)

/** Whether a server is at least version 0.`minor`. */
export function since(version: string | undefined, minor: number): boolean {
  const [major = 0, its = 0] = (version ?? '').split('.').map((part) => parseInt(part, 10) || 0)
  return major > 0 || its >= minor
}

/** One step of a reply: some text, some reasoning, a tool call or its result. */
export interface Item {
  type?: string
  id?: string
  call_id?: string
  name?: string
  arguments?: string
  status?: string
  hidden?: boolean
  content?: Part[] | null
  summary?: Part[] | null
  output?: Part[]
  [key: string]: unknown
}
interface Part { type?: string; text?: string; [key: string]: unknown }

export interface LiveEvent {
  chat_id?: string
  message_id?: string
  /** Set when the server waits for an answer; it goes back with this number. */
  ack?: number
  data: { type: string; data?: any }
}

/** Whether the server is summing up the start of a long chat, so that it fits the model. Nothing else arrives meanwhile. */
export const isCompacting = (output: unknown): boolean => Array.isArray(output) &&
  output.some((item) => item?.type === 'open_webui:context_compaction' && item.status === 'in_progress')

const setAt = <T>(list: T[], index: number, make: () => T, change: (value: T) => T): T[] => {
  const next = [...list]
  while (next.length <= index) next.push(make())
  next[index] = change(next[index]!)
  return next
}

const addTo = (parts: Part[] | null | undefined, index: number, type: string, delta: unknown): Part[] =>
  setAt<Part>(parts ?? [], index, () => ({ type, text: '' }), (part) => ({ ...part, text: (part.text ?? '') + String(delta ?? '') }))

/** Applies one streaming event to the steps so far. */
export function applyStep(items: Item[], event: Record<string, any>): Item[] {
  const type = String(event.type ?? '')
  const find = (wanted: Item): number => items.findIndex((item) =>
    (!!wanted.id && item.id === wanted.id) || (!!wanted.call_id && item.type === wanted.type && item.call_id === wanted.call_id))

  if (type === 'response.output_item.added' || type === 'response.output_item.done') {
    if (!event.item) return items
    const known = find(event.item)
    const at = known >= 0 ? known : event.output_index ?? items.length
    const next = [...items]
    if (known < 0 && type.endsWith('added')) next.splice(at, 0, event.item)
    else next[Math.min(at, next.length)] = event.item
    return next
  }
  if (type === 'response.completed') {
    // Covers only the last round, so earlier tool calls have to stay.
    return (event.response?.output ?? []).reduce((all: Item[], item: Item) =>
      applyStep(all, { type: 'response.output_item.done', item, output_index: all.length }), items)
  }

  const [, kind = '', action = ''] = type.split('.')
  if (!['delta', 'done', 'added'].includes(action)) return items
  const byId = event.item_id ? items.findIndex((item) => item.id === event.item_id || item.call_id === event.item_id) : -1
  const index = byId >= 0 ? byId : event.output_index ?? Math.max(items.length - 1, 0)
  // A step can start with its first words, without being announced.
  const blank = (): Item => ({
    id: event.item_id, status: 'in_progress', content: [],
    type: kind.startsWith('reasoning') ? 'reasoning' : kind.startsWith('function_call') ? 'function_call' : 'message'
  })
  const change = (update: (item: Item) => Item): Item[] => setAt(items, index, blank, update)
  const part = event.content_index ?? 0

  switch (`${kind}.${action}`) {
    case 'output_text.delta':
    case 'text.delta':
    case 'reasoning_text.delta':
      return change((item) => ({ ...item, content: addTo(item.content, part, 'output_text', event.delta) }))
    case 'reasoning_summary_text.delta':
      return change((item) => ({ ...item, summary: addTo(item.summary, event.summary_index ?? 0, 'summary_text', event.delta) }))
    case 'function_call_arguments.delta':
      return change((item) => ({ ...item, arguments: (item.arguments ?? '') + String(event.delta ?? '') }))
    case 'function_call_arguments.done':
      return event.arguments === undefined ? items : change((item) => ({ ...item, arguments: event.arguments }))
    case 'output_text.done':
    case 'text.done':
    case 'reasoning_text.done':
      return event.text === undefined ? items
        : change((item) => ({ ...item, content: setAt<Part>(item.content ?? [], part, () => ({ type: 'output_text' }), (p) => ({ ...p, text: event.text })) }))
    default:
      return items
  }
}

/** Puts in a complete copy of the reply so far, then whatever arrived while it was being fetched. */
export function applySnapshot(draft: Draft, output: Item[], sequence?: number): Draft {
  const { held, ...rest } = draft
  return (sequence === undefined ? [] : held ?? []).reduce(applyLive, { ...rest, output, sequence })
}

/** Applies one event from the server to the reply being written. */
export function applyLive(draft: Draft, event: LiveEvent['data']): Draft {
  const data = event.data ?? {}
  const sequence = typeof data.sequence === 'number' ? data.sequence : undefined
  switch (event.type) {
    case 'response:completion': {
      const last = draft.sequence ?? 0
      if (sequence !== undefined && sequence <= last) return draft
      // Something in between got lost: keep this one until a fresh copy arrives.
      if (draft.held || (sequence !== undefined && sequence > last + 1)) return { ...draft, held: [...(draft.held ?? []), event] }
      return { ...draft, output: applyStep(draft.output ?? [], data), sequence: sequence ?? draft.sequence }
    }
    case 'chat:completion': {
      let next = { ...draft }
      if (Array.isArray(data.output) && (data.done || sequence === undefined || sequence > (draft.sequence ?? 0))) {
        // Without a number, a new count starts: that happens when a reply goes on after a question.
        next = applySnapshot(next, data.output, sequence)
      }
      if (typeof data.content === 'string' && data.content) next.text = data.content
      const whole = data.choices?.[0]?.message?.content
      if (typeof whole === 'string' && whole) next.text = whole
      if (Array.isArray(data.sources)) next.sources = addSources(next.sources, data.sources)
      if (data.usage) next.usage = data.usage
      if (data.error) next.error = data.error
      if (data.done) next.ended = true
      return next
    }
    case 'chat:message:error':
      return { ...draft, error: data.error, ended: draft.ended || !!data.done }
    case 'chat:runs:cancel':
      return { ...draft, ...(Array.isArray(data.output) ? { output: data.output } : {}), ended: true }
    // Sent by functions an administrator installed.
    case 'message':
    case 'chat:message:delta':
      return { ...draft, text: draft.text + (data.content ?? '') }
    case 'replace':
    case 'chat:message':
      return { ...draft, text: data.content ?? '' }
    case 'source':
    case 'citation':
      return data.type ? draft : { ...draft, sources: addSources(draft.sources, [data]) }
    case 'files':
    case 'chat:message:files':
      return { ...draft, files: addFiles(draft.files, data.files) }
    default:
      return draft
  }
}

const addSources = (now: Source[], more: Source[]): Source[] => {
  const known = new Set(now.map((source) => JSON.stringify(source)))
  return [...now, ...more.filter((source) => !known.has(JSON.stringify(source)))]
}
const addFiles = (now: Attachment[] | undefined, more: Attachment[] | undefined): Attachment[] =>
  [...new Map([...(now ?? []), ...(more ?? [])].map((file) => [file.id ?? file.url ?? file.name, file])).values()]

/** What a reply being written would look like if it were saved now. */
export const draftMessage = (message: Message, draft: Draft): Message => ({
  ...message,
  ...(draft.output?.length ? { output: draft.output } : {}),
  content: blocksOf({ ...message, output: draft.output, content: draft.text }).flatMap((b) => (b.kind === 'text' ? [b.text] : [])).join('\n\n'),
  ...(draft.sources.length ? { sources: draft.sources } : {}),
  ...(draft.files?.length ? { files: draft.files } : {}),
  ...(draft.usage ? { usage: draft.usage } : {})
})

// -------------------------------------------------------------------- tasks

/** One step on the list a model keeps while it works on something bigger. Open WebUI calls them to-dos. */
export interface Task { text: string; status: 'pending' | 'in_progress' | 'completed' | 'cancelled' }

/** Reads the list from a saved chat or a live event, which both have it under the same name. */
export function tasksIn(from: any): Task[] {
  return (Array.isArray(from?.todos) ? from.todos as any[] : []).filter((task) => typeof task?.content === 'string' && task.content.trim()).map(({ content, status }) =>
    ({ text: content, status: ['in_progress', 'completed', 'cancelled'].includes(status) ? status : 'pending' }))
}

/** Whether there is still something to do. */
export const unfinished = (tasks: Task[]): boolean => tasks.some(({ status }) => status === 'pending' || status === 'in_progress')

// ---------------------------------------------------------------- questions

/** What a server says about how a model is set up. */
export interface ModelInfo {
  meta?: {
    capabilities?: Record<string, boolean> | null
    /** Those of `Feature` that are on from the start. */
    defaultFeatureIds?: string[] | null
    toolIds?: string[] | null
    skillIds?: string[] | null
    defaultFilterIds?: string[] | null
    imageModelId?: string
    videoModelId?: string
  } | null
  params?: { function_calling?: string; stream_response?: boolean } | null
}

/**
 * Whether the model calls its tools itself, rather than the server doing it before every message. `calling` is the
 * kind of tool calling that the person chose on the web page, which comes before the model's.
 */
export const callsTools = (version: string | undefined, model: ModelInfo | undefined, calling?: unknown): boolean =>
  runsReplies(version) && (calling ?? model?.params?.function_calling) !== 'legacy'

/**
 * How web search works for a model. With native tool calling it is one more tool, so it can always be on offer
 * ("auto") and the model decides. Otherwise the server searches before every single message, and with some
 * settings the user has to agree first, so there it takes a button ("ask").
 */
export function searchMode(config: { version?: string; features: Record<string, unknown> } | undefined, model: ModelInfo | undefined, calling?: unknown): 'off' | 'ask' | 'auto' {
  if (!config?.features.enable_web_search || model?.meta?.capabilities?.web_search === false) return 'off'
  return callsTools(config.version, model, calling) && !config.features.enable_web_search_confirmation ? 'auto' : 'ask'
}

/**
 * Whether tools may run without asking, as chosen in the web page for this chat or, failing that, for all chats.
 * The server takes a missing choice as a yes, so one we can't make out has to become "ask".
 */
export function approvalMode(chatParams: any, userSettings: any): 'full' | 'ask' | 'auto' | undefined {
  const mode = chatParams?.tool_approval_mode ?? userSettings?.ui?.params?.tool_approval_mode
  return mode == null ? undefined : mode === 'full' || mode === 'auto' ? mode : 'ask'
}

export interface Choice { id: string; title: string; text: string; options: { label: string; description?: string }[]; other: boolean }

/** Something the server needs from the person before the reply can go on. */
export type Question =
  | { kind: 'allow'; id: string; ack?: number; title: string; detail: string }
  | { kind: 'choose'; id: string; ack?: number; questions: Choice[] }
  | { kind: 'type'; id: string; ack: number; title: string; detail: string; placeholder: string; value: string; secret: boolean }

const choices = (raw: any): Choice[] => (Array.isArray(raw) ? raw : []).map((q) => ({
  id: String(q?.id ?? ''), title: String(q?.header ?? ''), text: String(q?.question ?? ''),
  options: (Array.isArray(q?.options) ? q.options : []).map((o: any) => ({ label: String(o?.label ?? ''), description: o?.description })),
  other: q?.allow_other !== false
}))

const parse = (json: string | undefined): any => { try { return JSON.parse(json || '{}') } catch { return {} } }

/** What an agent on a machine wants to do (utils/agents/acp.py): its own description of the call, which has the tool's name and input inside. */
function agentRequest(call: any): { title: string; detail: string } {
  const { toolCallId: _, status: _status, title, kind, rawInput, ...rest } = call ?? {}
  const name = String(title || kind || 'the agent to use a tool')
  // All the rest is shown too, so that nothing is allowed unseen.
  const more = Object.fromEntries(Object.entries(rest).filter(([, value]) => value != null && !(Array.isArray(value) && !value.length)))
  return { title: `Allow ${name}?`, detail: [rawInput, more].map(toolInput).filter(Boolean).join('\n') }
}

/** The question a paused reply is waiting on, if any. */
export function pendingQuestion(output: unknown): Question | null {
  const items: Item[] = Array.isArray(output) ? output : []
  const answered = new Set(items.filter((item) => item.type === 'function_call_output').map((item) => item.call_id))
  const call = items.find((item) => item.type === 'function_call' && !answered.has(item.call_id ?? item.id) &&
    (item.status === 'pending' || item.status === 'requires_approval') && item.approved !== true)
  if (!call) return null
  const id = call.call_id ?? call.id ?? ''
  if (call.name === 'agent_tool') return { kind: 'allow', id, ...agentRequest(parse(call.arguments)) }
  return call.name === 'ask_user'
    ? { kind: 'choose', id, questions: choices(parse(call.arguments).questions) }
    : { kind: 'allow', id, title: `Allow ${String(call.name ?? 'a tool').replace(/_/g, ' ')}?`, detail: toolInput(call.arguments) }
}

/** The question in a live event, for the cases where the server asks that way. */
export function liveQuestion(event: LiveEvent): Question | null {
  if (event.ack === undefined) return null
  const { type, data = {} } = event.data
  const base = { id: String(data.interaction_id ?? event.ack), ack: event.ack }
  if (type === 'request:user_input') return { ...base, kind: 'choose', questions: choices(data.questions) }
  if (type === 'confirmation') {
    const call = data.tool_call
    return { ...base, kind: 'allow', title: String(data.title || `Allow ${String(call?.name ?? 'this').replace(/_/g, ' ')}?`),
      detail: String(data.message || (call ? toolInput(call.arguments) : '')) }
  }
  if (type === 'input') {
    return { ...base, kind: 'type', title: String(data.title ?? 'A tool needs more details'), detail: String(data.message ?? ''),
      placeholder: String(data.placeholder ?? ''), value: String(data.value ?? ''), secret: (data.input?.type ?? data.type) === 'password' }
  }
  return null
}
