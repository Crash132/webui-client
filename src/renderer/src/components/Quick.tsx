import { Maximize2, SquarePen, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { Broken, usePage } from '../App'
import { useAnyCover } from '../lib/covers'
import { shortcut } from '../lib/platform'
import { canHandOver, catchUp, currentChat, getState, handOver, startNewChat, startNewQuestion, unsentIn, useStore } from '../lib/store'
import { Boundary } from './Boundary'
import { ChatView } from './ChatView'
import { ModelPicker } from './ModelPicker'

/** What a menu or a dialog needs, in a window that is otherwise only as tall as its message box. */
const ROOM = 440

/** The window for a quick question: a message box at first, and a whole chat once something is asked. */
export function Quick() {
  usePage()
  const ready = useStore((s) => s.phase === 'ready')
  const chat = useStore(currentChat)
  const started = Object.keys(chat.history.messages).length > 0 || !!chat.id
  const movable = useStore((s) => canHandOver(currentChat(s), s))
  const toast = useStore((s) => s.toast)
  const covered = useAnyCover()
  const root = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!ready) return // It isn't shown before the first of these.
    if (started) return window.app.sizeQuick(null)
    const measure = (): void => window.app.sizeQuick(Math.max(root.current!.offsetHeight, covered ? ROOM : 0))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root.current!)
    return () => observer.disconnect()
  }, [ready, started, covered])

  useEffect(() => window.app.onCommand((command) => {
    if (command === 'find') return void dispatchEvent(new Event('find:open'))
    const now = currentChat(getState())
    const { text, files } = unsentIn(now.key, getState())
    // It was out of sight for a while. What isn't finished yet stays all the same.
    const done = !now.streaming && !now.saveError && !text && !files.length
    if (command === 'new-chat') startNewQuestion()
    if (command === 'start-over' && done) startNewChat()
    dispatchEvent(new Event('composer:focus'))
  }), [])
  useEffect(() => {
    // Whatever Escape closes or stops first says so, by not letting it get here or by preventing its default.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !document.querySelector('dialog[open]')) window.app.hideQuick()
    }
    addEventListener('keydown', onKey)
    addEventListener('focus', catchUp)
    return () => { removeEventListener('keydown', onKey); removeEventListener('focus', catchUp) }
  }, [])

  return (
    <div ref={root} className={`quick ${started ? 'started' : ''}`}>
      {ready && <Boundary resetOn={[chat.key]} fallback={<Broken className="center" />}>
        <header className="top drag">
          <ModelPicker />
          <span className="grow" />
          {started && <>
            <button className="icon" aria-label="New question" title={`New question (${shortcut('N')})`} onClick={startNewQuestion}><SquarePen size={17} /></button>
            <button className="icon" aria-label="Open in the main window" title="Open in the main window" disabled={!movable} onClick={() => handOver()}><Maximize2 size={16} /></button>
          </>}
          <button className="icon" aria-label="Close" title="Close (Esc)" onClick={() => window.app.hideQuick()}><X size={18} /></button>
        </header>
        <ChatView plain />
      </Boundary>}
      <div className="toast-area" role="status">{toast && <div className="toast">{toast}</div>}</div>
    </div>
  )
}
