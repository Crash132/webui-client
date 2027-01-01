/** Finds text in what a chat shows. */

/** What is in a message but isn't part of what was said. */
const ASIDE = '.tools, .model-name, .code-bar, .cite, .waiting-reply, textarea'
/** Words in two of these never make one match. */
const BLOCK = 'p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, td, th, dt, dd, summary, button, div, article'
/** Goes between them, as nobody searches for it. */
const BREAK = '\0'

/** Every place, in order, regardless of upper and lower case, and also where a part of it is bold or a link. */
export function findIn(root: Element, query: string): StaticRange[] {
  const words = query.trim().split(/\s+/).filter(Boolean).map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'))
  if (!words.length) return []
  const { Node: kinds, NodeFilter: filter, StaticRange: Place } = root.ownerDocument.defaultView!
  const walker = root.ownerDocument.createTreeWalker(root, filter.SHOW_TEXT | filter.SHOW_ELEMENT, (node) =>
    node.nodeType === kinds.ELEMENT_NODE && (node as Element).matches(ASIDE) ? filter.FILTER_REJECT : filter.FILTER_ACCEPT)
  const pieces: { node: Text; start: number }[] = []
  let all = ''
  let block: Element | null = null
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === kinds.ELEMENT_NODE) {
      if ((node as Element).matches('br')) all += '\n'
      continue
    }
    const inside = node.parentElement!.closest(BLOCK)
    if (inside !== block) all += BREAK
    block = inside
    pieces.push({ node: node as Text, start: all.length })
    all += (node as Text).data
  }

  const found: StaticRange[] = []
  let at = 0
  for (const match of all.matchAll(new RegExp(words.join('\\s+'), 'giu'))) {
    const end = match.index + match[0].length
    while (pieces[at + 1] && pieces[at + 1]!.start <= match.index) at++
    let last = at
    while (pieces[last + 1] && pieces[last + 1]!.start < end) last++
    const [from, to] = [pieces[at]!, pieces[last]!]
    found.push(new Place({ startContainer: from.node, startOffset: match.index - from.start, endContainer: to.node, endOffset: end - to.start }))
  }
  return found
}

/** Whether one place comes before another. */
export const isBefore = (a: StaticRange, b: StaticRange): boolean => a.startContainer === b.startContainer
  ? a.startOffset < b.startOffset
  : !!(a.startContainer.compareDocumentPosition(b.startContainer) & 4) // It follows.

export const boxOf = ({ startContainer, startOffset, endContainer, endOffset }: StaticRange): DOMRect => {
  const range = startContainer.ownerDocument!.createRange()
  range.setStart(startContainer, startOffset)
  range.setEnd(endContainer, endOffset)
  return range.getBoundingClientRect()
}

/** Scrolls as little as needed to have a place in view: first within what scrolls by itself, such as code, then the chat. */
export function reveal(place: StaticRange, scroller: Element): void {
  for (let el = place.startContainer.parentElement; el; el = el.parentElement) {
    const isChat = el === scroller
    if (!isChat && !/auto|scroll/.test(getComputedStyle(el).overflow)) continue
    const [box, around] = [boxOf(place), el.getBoundingClientRect()]
    // In the chat, the search box is in front of the top.
    const margin = isChat ? 64 : 0
    if (box.top < around.top + margin || box.bottom > around.bottom - margin) el.scrollTop += box.top - around.top - around.height / 3
    if (box.left < around.left || box.right > around.right) el.scrollLeft += box.left - around.left - around.width / 3
    if (isChat) return
  }
}
