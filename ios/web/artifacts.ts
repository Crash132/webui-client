import { isArtifactId, type Artifact, type ArtifactTool, type Never, type Site } from '../../src/shared/artifacts.ts'
import { siteOf, whyNever } from '../../src/shared/sites.ts'
import type { AppBridge, AppState, ArtifactNews, ArtifactPage, Look } from '../../src/shared/types.ts'
import { listen, native, reply, request } from './native.ts'

/**
 * Artifacts on the iPhone: what src/main/artifact.ts is on the desktop. ios/Yavlo/Artifact.swift shows them, and lets
 * them reach their own files and the sites it is given from here. What they want beyond that is worked out here.
 */

/** How many sites one page gets to ask about. */
const MOST_SITES = 100

/** The sites that someone lets one version of an artifact connect to, and those they don't. */
interface Choices { version: string; allowed: string[]; blocked: string[] }

interface Shown {
  key: string
  /** Where the artifact's own files are on the server. The address works as the sign-in to them, and to nothing else. */
  path: string
  /** It has tools, so its page may learn things that mustn't leave: no other site can be allowed. */
  closed: boolean
  server: URL
  /** Other sites that it wanted to connect to, or that the person has decided about. */
  sites: Map<string, Site>
  /** What the choices about them are kept under. They are for one version. */
  saved: { artifact: string; version: string }
  /** Addresses at sites that are allowed, which turned out to lead on to somewhere else. */
  followed: Set<string>
  /** There is news about the sites on its way. */
  telling?: ReturnType<typeof setTimeout>
}

/** From ios/Yavlo/Artifact.swift. */
type News = { artifact: string } & (
  | { type: 'connect'; page: number; path: string }
  /** `data` is JSON. */
  | { type: 'message'; page: number; data: string }
  /** It tried to load this, and couldn't. */
  | { type: 'blocked'; url: string }
  /** A site that is allowed turned out to lead where no artifact may go. */
  | { type: 'refused'; site: string; why: Never }
  | { type: 'link'; url: string }
  | { type: 'print' }
  | { type: 'finger'; step: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel'; x: number; y: number; at: number }
  /** `status` is what the server answered with, 0 if it didn't, or nothing if it isn't about the server. */
  | { type: 'failed'; status?: number }
)

let shown: Shown | null = null
/** Goes up whenever what is on its way is no longer wanted. */
let turn = 0
/** By server, account and artifact. */
let choices: Record<string, Choices> = {}
/** Sites that turned out to lead where no artifact may go. */
const refused = new Map<string, Never>()

const hearing = new Set<(news: ArtifactNews) => void>()
const tell = (news: ArtifactNews): void => hearing.forEach((handler) => handler(news))

async function why({ closed, server }: Pick<Shown, 'closed' | 'server'>, name: string): Promise<Never | undefined> {
  // Where a bare address leads needs no looking up.
  const address = /^(?:http:\/\/)?(?:\[(.*)\]|(\d+\.\d+\.\d+\.\d+))(?::\d+)?$/.exec(name)
  const isPublic = !address || await native('isPublic', address[1] ?? address[2]) as boolean
  const never = whyNever(name, () => isPublic) ?? refused.get(name)
  if (never) return never
  if (address?.[1]) return 'odd' // There is no way to write one like that in a page's policy.
  if (name.replace('http://', '').split(':')[0] === server.hostname) return 'server'
  return closed ? 'tools' : undefined
}

const mayReach = (site?: Site): boolean => site?.choice === 'allowed' && !site.never

async function open(key: string, id: string, look: Look): Promise<ArtifactPage> {
  close()
  const mine = turn
  const { server, user, sites } = await native('state') as AppState & { sites: string }
  if (!server || !isArtifactId(id)) throw new Error("That isn't an artifact.")
  const address = new URL(server.url)
  const { version_id, data } = await request<Artifact>('GET', `/api/v1/artifacts/${id}`)
  // Exactly the version that the choices below are for, also if there is a new one by now.
  const page = await request<{ path?: string; closed?: boolean; tools?: ArtifactTool[]; state?: Record<string, unknown> }>(
    'POST', `/api/v1/artifacts/${id}/view`, { origin: address.origin, ...(version_id && { version_id }) })
  if (!/^\/api\/v1\/artifacts\/view\/[^/?#\\]+\/$/.test(page.path ?? '')) throw new Error("The server's answer about this artifact makes no sense.")
  const tools = page.tools ?? []
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([version_id, data])))
  const next: Shown = {
    key, path: page.path!, server: address, sites: new Map(), followed: new Set(),
    // The server says which pages are; one that has tools counts in any case.
    closed: page.closed !== false || tools.length > 0,
    saved: { artifact: [server.url, user?.id, id].join(' '), version: [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('') }
  }
  choices = JSON.parse(sites)
  const saved = choices[next.saved.artifact]
  // For any other version there is nothing, so the artifact asks again once it changes.
  const { allowed = [], blocked = [] }: Partial<Choices> = saved?.version === next.saved.version ? saved : {}
  for (const name of [...allowed, ...blocked]) {
    const never = await why(next, name)
    next.sites.set(name, { name, choice: never || blocked.includes(name) ? 'blocked' : 'allowed', ...(never && { never }) })
  }
  if (mine !== turn) throw new Error('This artifact was closed.')
  shown = next
  await native('openArtifact', id, {
    key, path: next.path, look: String(new URLSearchParams({ ...look })), isClosed: next.closed,
    sites: [...next.sites.values()].filter(mayReach).map((site) => site.name)
  })
  return { tools, state: page.state ?? {}, sites: [...next.sites.values()] }
}

function close(): void {
  turn++
  if (!shown) return
  shown = null
  void native('closeArtifact')
}

/** It wanted to load something from a site that it may not reach. */
async function notice(from: Shown, url: string): Promise<void> {
  const name = siteOf(url)
  if (name && mayReach(from.sites.get(name))) return follow(from, url)
  if (!name || from.sites.has(name) || from.sites.size >= MOST_SITES) return
  const site: Site = { name, choice: null }
  from.sites.set(name, site)
  const never = await why(from, name)
  if (never) site.never = never
  tellSites(from)
}

/**
 * A site that is allowed can pass a request on to one that isn't, as some do with every picture. WebKit then only says
 * that it stopped the first address, so this asks there where it leads.
 */
async function follow(from: Shown, url: string): Promise<void> {
  if (from.followed.has(url)) return
  from.followed.add(url)
  const next = await native('follow', url).catch(() => null) as string | null
  if (next) await notice(from, next)
}

/** A page can want a lot at once, so this waits a moment for the rest. */
function tellSites(from: Shown): void {
  from.telling ??= setTimeout(() => {
    from.telling = undefined
    if (from === shown) tell({ key: from.key, type: 'sites', sites: [...from.sites.values()] })
  }, 150)
}

/** A finger from the edge of the screen landed on the artifact, but is for what is around it: see `pullBack` in lib/touch.ts. */
function passOn({ step, x, y, at }: { step: string; x: number; y: number; at: number }): void {
  const touch = { identifier: -1, clientX: x, clientY: y }
  const touches = step === 'touchstart' || step === 'touchmove' ? [touch] : []
  const event = Object.assign(new Event(step, { bubbles: true, cancelable: true }), { touches, changedTouches: [touch] })
  // When it was there, and not when the page hears of it. That makes a difference to how fast it was.
  document.querySelector('.artifact')?.dispatchEvent(Object.defineProperty(event, 'timeStamp', { value: at }))
}

function remember({ sites, saved }: Shown): void {
  const those = (choice: Site['choice']): string[] => [...sites.values()].filter((site) => site.choice === choice).map((site) => site.name)
  const { [saved.artifact]: _, ...others } = choices
  const now: Choices = { version: saved.version, allowed: those('allowed'), blocked: those('blocked') }
  choices = now.allowed.length || now.blocked.length ? { ...others, [saved.artifact]: now } : others
  void native('saveSites', JSON.stringify(choices))
}

listen<News>('artifact')((news) => {
  const from = shown
  if (!from || news.artifact !== from.key) return
  const { key } = from
  if (news.type === 'blocked') return void notice(from, news.url)
  if (news.type === 'link') return tell({ key, type: 'link', url: news.url })
  if (news.type === 'print') return tell({ key, type: 'print' })
  if (news.type === 'finger') return passOn(news)
  // Only the artifact's own page knows its address.
  if (news.type === 'connect') return news.path.startsWith(from.path) ? tell({ key, type: 'connect', page: news.page }) : undefined
  if (news.type === 'message') {
    const data = JSON.parse(news.data) as unknown
    return data && typeof data === 'object' ? tell({ key, type: 'message', page: news.page, data: data as Record<string, unknown> }) : undefined
  }
  if (news.type === 'refused') {
    refused.set(news.site, news.why)
    from.sites.set(news.site, { name: news.site, choice: null, never: news.why })
    remember(from)
    return tellSites(from)
  }
  tell({ key, type: 'failed', message: news.status === undefined ? 'This artifact stopped working. Choose Refresh to start it again.'
    : news.status === 401 ? 'This page has expired. Choose Refresh to open it again.'
      : news.status ? `The server returned an error (${news.status}).` : "Couldn't load this artifact from the server." })
})

const ifOpen = async (key: string, run: () => Promise<any>): Promise<any> => {
  if (shown?.key !== key) throw new Error("The artifact isn't open.")
  return run()
}

type Calls = 'openArtifact' | 'placeArtifact' | 'pictureArtifact' | 'tellArtifact' | 'chooseSites' | 'printArtifact' | 'saveArtifact' | 'closeArtifact' | 'onArtifact'

export const artifacts = (fileName: (title: string, extension: string) => string): Pick<AppBridge, Calls> => ({
  openArtifact: (key, id, look) => reply(() => open(key, id, look)),
  placeArtifact: (place) => void native('placeArtifact', place && [place.x, place.y, place.width, place.height]),
  // It is behind this page, which can have something in front of it at any time. So it needs no picture of it.
  pictureArtifact: async () => null,
  tellArtifact: (key, page, message) => { if (shown?.key === key) void native('tellArtifact', page, JSON.stringify(message)) },
  async chooseSites(key, names, choice) {
    if (shown?.key !== key) return
    for (const name of names) {
      const site = shown.sites.get(name)
      if (!site || (choice === 'allowed' && site.never)) continue
      if (choice) site.choice = choice
      else shown.sites.delete(name)
    }
    remember(shown)
  },
  printArtifact: (key) => reply(() => ifOpen(key, () => native('printArtifact', document.title))),
  saveArtifact: (key, title) => reply(async () => {
    await ifOpen(key, () => native('saveArtifact', fileName(title, 'pdf')))
    return false // From here on it is between iOS and the person, and needs no message from us.
  }),
  closeArtifact: close,
  onArtifact(handler) {
    hearing.add(handler)
    return () => hearing.delete(handler)
  }
})
