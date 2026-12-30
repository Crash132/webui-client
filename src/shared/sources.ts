import type { Citation } from './chat.ts'

/** A page or file that was read for a reply. It has several numbers if it was read more than once. */
export interface Page {
  numbers: number[]
  /** The title or file name, with as much of the path as it takes to tell it from others on the same site. */
  name: string
  site?: string
  /** Whether the name says enough without the site. */
  clear: boolean
  address?: string
  excerpts: string[]
}
export interface Group { heading?: string; pages: Page[] }
export interface Section { heading?: string; groups: Group[] }

/** Lists longer than this are grouped by site. */
const LONG = 10

/** The page itself, for an address that goes through a reader, such as https://r.jina.ai/https://example.com. */
function realAddress(address: string): URL {
  const url = new URL(address)
  const path = url.href.slice(url.origin.length + 1)
  const inner = /^(https?)(?::|%3A)(?:\/|%2F){1,2}(.+)$/i.exec(path)
  if (!inner) return url
  const rest = /^https?%3A/i.test(path) ? decoded(inner[2]!) : inner[2]!
  const real = `${inner[1]}://${rest}`
  return URL.canParse(real) ? realAddress(real) : url
}

function decoded(text: string): string {
  try { return decodeURIComponent(text) } catch { return text }
}

/** The part after # only matters where a site uses it for its pages. */
const extra = (url: URL): string => url.search + (/^#[/!]/.test(url.hash) ? url.hash : '')
const pathOf = (url: URL): string => url.host + url.pathname.replace(/\/+$/, '')

interface Draft { page: Page; url?: URL; title?: string; folders: number }

/** Puts citations of the same page together, and gives every page a name that tells it apart. */
export function pagesOf(citations: Citation[]): Page[] {
  const drafts = new Map<string, Draft>()
  for (const { number, id, name, url: address, excerpts } of citations) {
    const url = address ? realAddress(address) : undefined
    const key = url ? pathOf(url) + extra(url) : `not a page: ${id}`
    let draft = drafts.get(key)
    if (!draft) {
      const site = url?.host.replace(/^www\./, '')
      draft = { page: { numbers: [], name, clear: true, excerpts: [], ...(url ? { site, address: url.href } : {}) }, url, folders: 0 }
      drafts.set(key, draft)
    }
    // Without a title, the name is the site's or the address once more.
    if (!url || ![new URL(address!).hostname, url.hostname, pathOf(url)].includes(name.replace(/\/+$/, ''))) draft.title ??= name
    const { page } = draft
    if (!page.numbers.includes(number)) page.numbers.push(number)
    for (const excerpt of excerpts) if (!page.excerpts.includes(excerpt)) page.excerpts.push(excerpt)
  }

  const all = [...drafts.values()]
  const paths = count(all.map(({ url }) => url && pathOf(url)))
  const nameOf = ({ page, url, title, folders }: Draft): string => {
    if (!url) return title ?? page.name
    const segments = url.pathname.split('/').filter(Boolean).map(decoded)
    // The rest of the address is noise, unless it is the only difference.
    const rest = paths.get(pathOf(url))! > 1 ? decoded(extra(url)) : ''
    if (title && !folders) return title
    const file = segments.slice(-(title ? folders : folders + 1)).join('/') + rest || page.site!
    return title ? `${title} · ${file}` : file
  }
  for (let again = true; again;) {
    again = false
    for (const draft of all) draft.page.name = nameOf(draft)
    const same = count(all.map(({ page }) => `${page.site} ${page.name}`))
    for (const draft of all) {
      if (same.get(`${draft.page.site} ${draft.page.name}`)! < 2 || !draft.url) continue
      if (draft.folders < draft.url.pathname.split('/').filter(Boolean).length + 1) { draft.folders++; again = true }
    }
  }
  const names = count(all.map(({ page }) => page.name))
  for (const { page, title } of all) page.clear = !page.site || page.name === page.site || (!!title && names.get(page.name) === 1)
  return all.map(({ page }) => page)
}

function count<T>(values: T[]): Map<T, number> {
  const counts = new Map<T, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return counts
}

export const labelOf = (page: Page): string => page.clear ? page.name : `${page.name} · ${page.site}`

/** The list under a reply: what it cites comes first, and long lists are grouped by site. */
export function sectionsOf(pages: Page[], cited: Set<number>): Section[] {
  const isCited = (page: Page): boolean => page.numbers.some((number) => cited.has(number))
  const [yes, no] = [pages.filter(isCited), pages.filter((page) => !isCited(page))]
  if (!yes.length) return no.length ? [{ groups: bySite(no) }] : []
  return [{ heading: 'Cited', groups: bySite(yes) }, ...(no.length ? [{ heading: 'Also read', groups: bySite(no) }] : [])]
}

function bySite(pages: Page[]): Group[] {
  const sites = count(pages.map((page) => page.site))
  // A heading for a single page would only make the list longer.
  const shared = (page: Page): boolean => !!page.site && sites.get(page.site)! > 1
  if (pages.length <= LONG || !pages.some(shared)) return [{ pages }]
  const groups = new Map<string, Group>()
  for (const page of pages.filter(shared)) {
    if (!groups.has(page.site!)) groups.set(page.site!, { heading: page.site, pages: [] })
    groups.get(page.site!)!.pages.push(page)
  }
  const others = pages.filter((page) => !shared(page))
  return [...groups.values(), ...(others.length ? [{ heading: 'Other', pages: others }] : [])]
}
