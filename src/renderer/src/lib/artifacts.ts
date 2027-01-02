import {
  allowedTools, artifactProblem, settingsWithoutTools, settingsWithTools, whyNoArtifacts, type Artifact, type ArtifactTool, type Site
} from '../../../shared/artifacts'
import type { LiveEvent } from '../../../shared/native'
import type { ArtifactNews, Look, ServerConfig, User } from '../../../shared/types'

/** The artifact in the panel beside the chat. */
export interface OpenArtifact {
  id: string
  title: string
  loading: boolean
  /** Why it can't be shown. */
  problem: string | null
  question: ArtifactQuestion | null
  /** Sites it wanted to connect to, or that were decided about. */
  sites: Site[]
  tools: ArtifactTool[]
}

/** Something an artifact wants to do that is up to the person. */
export type ArtifactQuestion = { id: string } & Asked
type Asked =
  | { kind: 'tools'; tools: ArtifactTool[]; owner: string }
  | { kind: 'call'; name: string; input: string }
  | { kind: 'link'; url: string }

interface App {
  get: () => OpenArtifact | null
  set: (artifact: OpenArtifact | null) => void
  /** Who is signed in, and where. */
  where: () => { config?: ServerConfig; user?: User | null }
  api: <T>(method: string, path: string, body?: unknown) => Promise<T>
  toast: (text: string) => void
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const status = (e: unknown): number => (e as { status?: number } | null)?.status ?? 0

/** What an artifact is told about how the app looks. The tests have no page to look at. */
function look(): Look {
  const style = globalThis.document?.documentElement && globalThis.getComputedStyle?.(document.documentElement)
  return {
    theme: globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
    language: navigator.language, font: style?.fontFamily ?? '', fontSize: style?.fontSize ?? ''
  }
}

/** One loading of an artifact. Refreshing makes a new one, and whatever the old one still wanted comes to nothing. */
class Page {
  readonly key = crypto.randomUUID()
  /** Changes made here come back from the server under this name. */
  readonly client = crypto.randomUUID()
  closed = false
  /** What its files and tools were. */
  data = ''
  owner = ''
  tools: ArtifactTool[] = []
  state: Record<string, unknown> = {}
  /** Goes up each time the page connects; 0 until it does. */
  number = 0
  ready: Promise<void> = Promise.resolve()
  approving: Promise<boolean> | null = null
  /** Its tools were allowed since it was opened. */
  approved = false
  asking: Promise<unknown> = Promise.resolve()
  answer: ((yes: boolean) => void) | null = null
  saving: Promise<unknown> = Promise.resolve()

  tell(type: string, more: object = {}, number = this.number): void {
    if (!this.closed && number) window.app.tellArtifact(this.key, number, { type, ...more })
  }

  close(): void {
    this.closed = true
    this.answer?.(false)
  }
}

/**
 * Runs the artifact in the panel, as the web page does (ArtifactFrame.svelte): its saved data, its tools, and news
 * from the server. The page itself is in a view of its own that belongs to the main process (src/main/artifact.ts).
 */
export function artifactPanel({ get, set, where, api, toast }: App) {
  let page: Page | null = null
  const path = (id: string, rest = ''): string => `/api/v1/artifacts/${id}${rest}`
  const patch = (change: Partial<OpenArtifact>): void => { const now = get(); if (now) set({ ...now, ...change }) }

  function fail(problem: string): void {
    page?.close()
    page = null
    window.app.closeArtifact()
    patch({ loading: false, problem, question: null })
  }

  function close(): void {
    page?.close()
    page = null
    if (!get()) return
    window.app.closeArtifact()
    set(null)
  }

  async function load(): Promise<void> {
    const now = get()
    if (!now) return
    page?.close()
    const mine = page = new Page()
    set({ ...now, loading: true, problem: null, question: null, sites: [], tools: [] })
    const { config, user } = where()
    const why = whyNoArtifacts(config, user)
    if (why) return fail(why)
    mine.ready = (async () => {
      const artifact = await api<Artifact>('GET', path(now.id))
      if (mine.closed) return
      mine.data = JSON.stringify(artifact.data)
      mine.owner = artifact.user?.name ?? ''
      const reply = await window.app.openArtifact(mine.key, now.id, look())
      if (mine.closed) return
      if (!reply.ok) throw Object.assign(new Error(reply.message), { status: reply.status })
      mine.tools = reply.data.tools
      mine.state = reply.data.state
      patch({ title: artifact.title, loading: false, sites: reply.data.sites, tools: mine.tools })
    })()
    await mine.ready.catch((e) => { if (!mine.closed) fail(artifactProblem(status(e), message(e))) })
  }

  /** Something about it may be different. Its page starts over only if its files or tools are. */
  async function check(): Promise<void> {
    const mine = page
    const now = get()
    if (!now) return
    if (!mine) return load()
    await mine.ready.catch(() => {})
    if (mine.closed) return
    try {
      const artifact = await api<Artifact>('GET', path(now.id))
      if (mine.closed) return
      if (JSON.stringify(artifact.data) !== mine.data) return await load()
      patch({ title: artifact.title })
    } catch (e) {
      // Offline or busy: what is on the screen still works, or says for itself what doesn't.
      if (!mine.closed && [403, 404].includes(status(e))) fail(artifactProblem(status(e), message(e)))
    }
  }

  // Questions come one at a time.

  function ask(mine: Page, question: Asked): Promise<boolean> {
    const asked = mine.asking.then(() => new Promise<boolean>((resolve) => {
      if (mine.closed) return resolve(false)
      mine.answer = (yes) => {
        mine.answer = null
        if (!mine.closed) patch({ question: null })
        resolve(yes)
      }
      patch({ question: { id: crypto.randomUUID(), ...question } })
    }))
    mine.asking = asked
    return asked
  }

  const settings = (): Promise<unknown> => api('GET', '/api/v1/users/user/settings')

  /** The first call of a tool asks about all of them, and a yes is kept where the web page keeps it. */
  function approve(mine: Page): Promise<boolean> {
    return mine.approving ??= (async () => {
      const { id } = get()!
      const yes = await ask(mine, { kind: 'tools', tools: mine.tools, owner: mine.owner })
      // Read right before, so that nothing the web page has changed gets lost.
      mine.approved = yes
      if (yes) await settings().then((now) => api('POST', '/api/v1/users/user/settings/update', settingsWithTools(now, id, mine.tools))).catch(() => {})
      return yes
    })()
  }

  async function call(mine: Page, name: string, input: unknown): Promise<unknown> {
    const { id } = get()!
    const tool = mine.tools.find((t) => t.name === name)
    if (!tool) throw new Error(`This artifact may not call "${name}".`)
    // If that can't be found out, it asks.
    const allowed = mine.approving ? false : allowedTools(await settings().catch(() => null), id).includes(name)
    if (!allowed && !(await approve(mine))) throw new Error('The tools of this artifact were not allowed.')
    if (!tool.read_only && !(await ask(mine, { kind: 'call', name, input: JSON.stringify(input, null, 2) }))) throw new Error('Tool call cancelled')
    if (mine.closed) throw new Error('This artifact was closed.')
    return (await api<{ result: unknown }>('POST', path(id, '/call'), { name, arguments: input })).result
  }

  const change = (mine: Page, changes: Record<string, unknown>): void => {
    mine.state = Object.fromEntries(Object.entries({ ...mine.state, ...changes }).filter(([, value]) => value !== null))
  }

  /** Saves in the order the page asked, so the last value it set is the one that stays. */
  function save(mine: Page, key: string, value: unknown): Promise<void> {
    const { id } = get()!
    const saved = mine.saving.then(async () => {
      await api('POST', path(id, '/state/update'), { changes: { [key]: value }, client_id: mine.client })
      change(mine, { [key]: value })
    })
    mine.saving = saved.catch(() => {})
    return saved
  }

  async function refreshState(mine: Page): Promise<void> {
    const { id } = get() ?? {}
    if (!id || mine.closed) return
    try {
      mine.state = await api('GET', path(id, '/state'))
      mine.tell('state', { state: mine.state })
    } catch { /* Keep what we have. */ }
  }

  async function answerPage(mine: Page, number: number, data: Record<string, unknown>): Promise<void> {
    const { id, type } = data
    if (type !== 'set' && type !== 'call') return
    try {
      const value = type === 'set' ? await save(mine, String(data.key), data.value ?? null) : await call(mine, String(data.name), data.arguments ?? {})
      mine.tell('result', { id, value: value ?? null }, number)
    } catch (e) {
      // The page showed the value before it was saved, so put back what is.
      if (type === 'set') await refreshState(mine)
      mine.tell('result', { id, error: message(e) }, number)
    }
  }

  async function print(how: 'print' | 'pdf'): Promise<void> {
    const mine = page
    if (!mine) return
    // Paper is white.
    const light = look().theme === 'dark'
    if (light) {
      mine.tell('context', { context: { ...look(), theme: 'light' } })
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    const reply = await (how === 'pdf' ? window.app.saveArtifact(mine.key, get()?.title ?? 'Artifact') : window.app.printArtifact(mine.key))
    if (light) mine.tell('context', { context: look() })
    if (!reply.ok) toast(`Couldn't ${how === 'pdf' ? 'save' : 'print'} the artifact. ${reply.message}`)
    else if (reply.data === true) toast('Saved as PDF.')
  }

  return {
    async open(id: string, title = 'Artifact'): Promise<void> {
      if (get()?.id === id) return check()
      set({ id, title, loading: true, problem: null, question: null, sites: [], tools: [] })
      await load()
    },

    refresh: load,

    close,

    answer: (yes: boolean): void => page?.answer?.(yes),

    /** Decides about sites it wants to connect to, or, with null, lets it ask again. */
    async chooseSites(names: string[], choice: Site['choice']): Promise<void> {
      const mine = page
      if (!mine) return
      await window.app.chooseSites(mine.key, names, choice)
      if (mine.closed) return
      // What was blocked while it loaded is missing, and what it has loaded stays until it starts over.
      if (choice !== 'blocked') return load()
      patch({ sites: get()!.sites.map((site) => (names.includes(site.name) ? { ...site, choice } : site)) })
    },

    /** Which of its tools it may use without asking about all of them first. */
    async toolsAllowed(): Promise<string[]> {
      const mine = page
      const saved = allowedTools(await settings(), get()?.id ?? '')
      return mine?.tools.map((tool) => tool.name).filter((name) => mine.approved || saved.includes(name)) ?? []
    },

    async forgetTools(): Promise<void> {
      const mine = page
      const { id } = get() ?? {}
      if (!mine || !id) return
      await api('POST', '/api/v1/users/user/settings/update', settingsWithoutTools(await settings(), id))
      mine.approving = null
      mine.approved = false
    },

    /** The app looks different now, such as dark. */
    restyle: (): void => page?.tell('context', { context: look() }),

    print,

    /** From the view that shows it. */
    async news(news: ArtifactNews): Promise<void> {
      const mine = page
      if (!mine || news.key !== mine.key) return
      if (news.type === 'back') return close()
      await mine.ready.catch(() => {})
      if (mine.closed) return
      if (news.type === 'failed') return fail(news.message)
      if (news.type === 'sites') return patch({ sites: news.sites })
      if (news.type === 'connect') {
        mine.number = news.page
        return mine.tell('connected', { state: mine.state })
      }
      if (news.type === 'message') return void answerPage(mine, news.page, news.data)
      if (news.type === 'print') return print('print')
      // A page can't pile these up: each takes a click, and the question is on top of the page.
      if (await ask(mine, { kind: 'link', url: news.url })) window.app.openExternal(news.url)
    },

    /** From the server, about any artifact. Returns whether that is what the event was. */
    live({ data: { type, data } }: LiveEvent): boolean {
      if (!type.startsWith('artifact:')) return false
      const id = get()?.id
      if (!id || (data?.id !== undefined && data.id !== id)) return true
      if (type === 'artifact:deleted') fail(artifactProblem(404, ''))
      else if (type === 'artifact:state:updated' && page && data?.changes && data.client_id !== page.client) {
        change(page, data.changes)
        page.tell('change', { changes: data.changes })
      } else if (type === 'artifact:updated' || type === 'artifact:access:updated') void check()
      return true
    },

    /** The live connection is back, and may have missed something. */
    catchUp(): void {
      if (!page) return
      void check().then(() => page && refreshState(page))
    }
  }
}
