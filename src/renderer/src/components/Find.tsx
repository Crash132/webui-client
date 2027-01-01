import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { boxOf, findIn, isBefore, reveal } from '../lib/find'
import { hasShortcutKey } from '../lib/platform'

interface Props {
  /** What scrolls, and what is in it. Neither is there while the chat is empty. */
  scroller: RefObject<HTMLElement | null>
  column: RefObject<HTMLElement | null>
}

/** The search within a chat. Nothing shows until someone asks for it. */
export function Find({ scroller, column }: Props) {
  const [query, setQuery] = useState<string | null>(null)
  /** Goes up each time someone asks, also while it is open. */
  const [asked, setAsked] = useState(0)
  /** What was selected then, to start from there. */
  const from = useRef<StaticRange | null>(null)

  useEffect(() => {
    const open = (): void => {
      // Not behind a dialog, or behind an artifact that covers the chat.
      if (!column.current || column.current.closest('[inert]') || document.querySelector('dialog[open]')) return
      const selection = getSelection()
      const selected = selection && column.current.contains(selection.anchorNode) ? selection.toString().trim() : ''
      const usable = !!selected && selected.length <= 100 && !selected.includes('\n')
      from.current = usable ? new StaticRange(selection!.getRangeAt(0)) : null
      setQuery((now) => (usable ? selected : now ?? ''))
      setAsked((n) => n + 1)
    }
    const onKey = (e: KeyboardEvent): void => {
      // With both of the first two, a Mac goes into full screen.
      if (hasShortcutKey(e) && e.ctrlKey !== e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') { e.preventDefault(); open() }
    }
    addEventListener('keydown', onKey)
    addEventListener('find:open', open)
    return () => { removeEventListener('keydown', onKey); removeEventListener('find:open', open) }
  }, [])

  return query === null ? null : <Bar scroller={scroller} column={column} from={from} query={query} asked={asked} onQuery={setQuery}
    onClose={() => { setQuery(null); dispatchEvent(new Event('composer:focus')) }} />
}

function Bar({ scroller, column, from, query, asked, onQuery, onClose }: Props & {
  from: RefObject<StaticRange | null>; query: string; asked: number; onQuery: (query: string) => void; onClose: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const found = useRef<StaticRange[]>([])
  const at = useRef(-1)
  const [shown, setShown] = useState({ at: -1, count: 0 })

  useEffect(() => { input.current!.focus(); input.current!.select() }, [asked])
  useEffect(() => () => mark([], -1), [])

  const go = (to: number, scroll = true): void => {
    at.current = to
    mark(found.current, to)
    setShown({ at: to, count: found.current.length })
    if (scroll && found.current[to] && scroller.current) reveal(found.current[to], scroller.current)
  }
  const step = (by: number): void => {
    const { length } = found.current
    if (length) go((at.current + by + length) % length)
  }

  useEffect(() => {
    if (!column.current) return
    const search = (typed: boolean): void => {
      const before = from.current ?? found.current[at.current]
      from.current = null
      const index = at.current
      found.current = findIn(column.current!, query)
      go(nearest(found.current, before, index, scroller.current!), typed)
    }
    search(true)
    // A reply being written, or something that was folded, can have more. That doesn't move what is being read.
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new MutationObserver(() => { timer ??= setTimeout(() => { timer = undefined; search(false) }, 150) })
    observer.observe(column.current, { childList: true, characterData: true, subtree: true })
    return () => { observer.disconnect(); clearTimeout(timer) }
  }, [query, asked])

  const { at: current, count } = shown
  return (
    <div className="find" role="search" onKeyDown={(e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }}>
      <input ref={input} value={query} onChange={(e) => onQuery(e.target.value)} placeholder="Find in this chat" aria-label="Find in this chat" spellCheck={false}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); step(e.shiftKey ? -1 : 1) } }} />
      <span role="status">{!query.trim() ? '' : count ? `${current + 1} of ${count}` : 'No results'}</span>
      <button className="icon small" aria-label="Previous match" title="Previous (Shift+Enter)" disabled={!count} onClick={() => step(-1)}><ChevronUp size={16} /></button>
      <button className="icon small" aria-label="Next match" title="Next (Enter)" disabled={!count} onClick={() => step(1)}><ChevronDown size={16} /></button>
      <button className="icon small" aria-label="Close the search" title="Close (Esc)" onClick={onClose}><X size={16} /></button>
    </div>
  )
}

/** Where to be among new matches: at the one before, or the next one after it, and at first at what is in view. */
function nearest(found: StaticRange[], before: StaticRange | undefined, index: number, scroller: Element): number {
  if (!found.length) return -1
  if (before?.startContainer.isConnected) return Math.max(0, found.findIndex((place) => !isBefore(place, before)))
  // That piece of text was drawn anew.
  if (before) return Math.max(0, Math.min(index, found.length - 1))
  const { top } = scroller.getBoundingClientRect()
  let [low, high] = [0, found.length - 1]
  while (low < high) {
    const middle = (low + high) >> 1
    if (boxOf(found[middle]!).bottom > top) high = middle
    else low = middle + 1
  }
  return low
}

/** Colors the matches without touching the page, which React wouldn't expect. See ::highlight in the style sheet. */
function mark(found: StaticRange[], at: number): void {
  const all = new Highlight()
  found.forEach((place, i) => { if (i !== at) all.add(place) })
  CSS.highlights.set('find', all)
  CSS.highlights.set('find-current', found[at] ? new Highlight(found[at]) : new Highlight())
}
