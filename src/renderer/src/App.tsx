import { Ghost, LoaderCircle, PanelLeft, SquarePen } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { ArtifactPanel } from './components/ArtifactPanel'
import { Boundary } from './components/Boundary'
import { ArtifactsButton } from './components/ChatArtifacts'
import { ChatView } from './components/ChatView'
import { ModelPicker } from './components/ModelPicker'
import { OpenChatMenu } from './components/OpenChatMenu'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { SignIn } from './components/SignIn'
import { cover } from './lib/covers'
import { hasShortcutKey, isPhone, shortcut } from './lib/platform'
import { catchUp, currentChat, startNewChat, useStore } from './lib/store'
import { leaveText, pullList } from './lib/touch'

const NARROW = 760
const SIDEBAR = 268
/** The least that a chat and an artifact can do with, next to each other. */
const CHAT = 360
const ARTIFACT = 400

/** What the page of each window does, whatever is in it. */
export function usePage(): void {
  const textSize = useStore((s) => s.app?.settings.textSize ?? 'medium')
  useEffect(() => { document.documentElement.dataset.text = textSize }, [textSize])
  useEffect(() => {
    const point = ({ target }: MouseEvent): void => {
      if (target instanceof HTMLImageElement) window.app.pointAtImage(target.src, target.dataset.name ?? target.alt)
    }
    addEventListener('contextmenu', point)
    return () => removeEventListener('contextmenu', point)
  }, [])
  // The keyboard of a phone makes the page shorter. What someone is about to type into has to stay in sight.
  useEffect(() => {
    if (!isPhone) return
    const show = (): void => { if (document.activeElement?.matches('input, textarea')) document.activeElement.scrollIntoView({ block: 'nearest' }) }
    addEventListener('resize', show)
    return () => removeEventListener('resize', show)
  }, [])
}

export function App() {
  usePage()
  const phase = useStore((s) => s.phase)
  if (phase === 'loading') return <div className="splash drag"><LoaderCircle className="spin" /></div>
  return (
    <Boundary resetOn={[phase]} fallback={<Broken className="splash" />}>
      {phase === 'sign-in' ? <SignIn /> : <Workspace />}
    </Boundary>
  )
}

export function Broken({ className }: { className: string }) {
  return (
    <div className={`${className} drag`} role="alert">
      <div>Something went wrong here. <button className="link" onClick={() => location.reload()}>Reload the window</button></div>
    </div>
  )
}

const useWidth = (): number => useSyncExternalStore((listener) => {
  addEventListener('resize', listener)
  return () => removeEventListener('resize', listener)
}, () => innerWidth)

/** The line between the chat and an artifact, to drag or to move with the arrow keys. */
function Divider({ width, most, onChange }: { width: number; most: number; onChange: (width: number) => void }) {
  const from = useRef<{ x: number; width: number } | null>(null)
  return (
    <div className="divider" role="separator" aria-orientation="vertical" aria-label="Width of the artifact" tabIndex={0}
      aria-valuenow={Math.round(width)} aria-valuemin={ARTIFACT} aria-valuemax={most}
      onPointerDown={(e) => { from.current = { x: e.clientX, width }; e.currentTarget.setPointerCapture(e.pointerId) }}
      onPointerMove={(e) => { if (from.current) onChange(from.current.width + from.current.x - e.clientX) }}
      onLostPointerCapture={() => { from.current = null }}
      onKeyDown={(e) => {
        const step = { ArrowLeft: 40, ArrowRight: -40 }[e.key]
        if (step) { e.preventDefault(); onChange(width + step) }
      }} />
  )
}

function Workspace() {
  const [sidebar, setSidebar] = useState(() => !isPhone && innerWidth >= NARROW && localStorage.getItem('sidebar') !== 'hidden')
  const [settings, setSettings] = useState(false)
  const chat = useStore(currentChat)
  const toast = useStore((s) => s.toast)
  const artifact = useStore((s) => !!s.artifact || s.artifactList)
  const windowWidth = useWidth()
  // Then the list covers the chat. On a phone it does so on its side too.
  const narrow = isPhone || windowWidth < NARROW
  const room = windowWidth - (sidebar && !narrow ? SIDEBAR : 0)
  const over = artifact && (isPhone || room < CHAT + ARTIFACT)
  const [wanted, setWanted] = useState(() => Number(localStorage.getItem('artifact-width')) || 0)
  const width = Math.max(ARTIFACT, Math.min(wanted || room / 2, room - CHAT))
  const started = Object.keys(chat.history.messages).length > 0 || !!chat.id

  useEffect(() => localStorage.setItem('sidebar', sidebar ? 'shown' : 'hidden'), [sidebar])
  useEffect(() => { if (wanted) localStorage.setItem('artifact-width', String(Math.round(wanted))) }, [wanted])
  // There the list of chats is in front of everything.
  useEffect(() => { if (artifact && sidebar && narrow) return cover() }, [artifact, sidebar, narrow])
  // On a phone it is always there, out of sight, so that a finger can pull it in.
  const workspace = useRef<HTMLDivElement>(null)
  useEffect(() => { if (isPhone && !over) return pullList(workspace.current!, sidebar, setSidebar) }, [over, sidebar])
  useEffect(() => { if (isPhone && sidebar) leaveText() }, [sidebar])
  useEffect(() => window.app.onCommand((command) => {
    if (command === 'new-chat') startNewChat()
    if (command === 'settings') setSettings(true)
    if (command === 'toggle-sidebar') setSidebar((on) => !on)
    if (command === 'search') {
      setSidebar(true)
      setTimeout(() => dispatchEvent(new Event('search:focus'))) // Once the sidebar is there.
    }
    if (command === 'find') dispatchEvent(new Event('find:open'))
    if (command === 'focus-composer') dispatchEvent(new Event('composer:focus'))
  }), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (hasShortcutKey(e) && e.key === 'b') { e.preventDefault(); setSidebar((on) => !on) }
    }
    // Someone who used another computer comes back to a window that may have been in front all the time. A phone is off by then.
    let last = Date.now()
    const back = (): void => {
      if (Date.now() - last > 30_000) catchUp()
      last = Date.now()
    }
    const signs = isPhone ? [] : ['pointermove', 'pointerdown', 'keydown', 'wheel']
    addEventListener('keydown', onKey)
    for (const sign of ['focus', 'online']) addEventListener(sign, catchUp)
    for (const sign of signs) addEventListener(sign, back, { passive: true })
    return () => {
      removeEventListener('keydown', onKey)
      for (const sign of ['focus', 'online']) removeEventListener(sign, catchUp)
      for (const sign of signs) removeEventListener(sign, back)
    }
  }, [])
  useEffect(() => {
    if (isPhone) return
    const narrow = matchMedia(`(max-width: ${NARROW - 1}px)`)
    const change = (): void => { if (narrow.matches) setSidebar(false) }
    narrow.addEventListener('change', change)
    return () => narrow.removeEventListener('change', change)
  }, [])
  // On a narrow window the list covers the chat, so get it out of the way once something is picked. Not any later than that
  // is drawn: someone may have opened the list again by then.
  const opened = useStore((s) => s.artifact?.id)
  // Going to Code or back only changes the list, and nothing in it is picked yet.
  const inCode = useRef(!!chat.code)
  useLayoutEffect(() => {
    const switched = inCode.current !== !!chat.code
    inCode.current = !!chat.code
    if (narrow && !switched) setSidebar(false)
  }, [chat.key, opened])
  const hideList = (): void => setSidebar(false)
  // Also for the chat that is there already.
  useEffect(() => {
    if (!narrow) return
    addEventListener('composer:focus', hideList)
    return () => removeEventListener('composer:focus', hideList)
  }, [narrow])
  const startNew = <button className="icon" aria-label="New chat" title={`New chat (${shortcut('N')})`} onClick={() => startNewChat()}><SquarePen size={18} /></button>

  return (
    <div ref={workspace} className={`workspace ${sidebar ? '' : 'no-sidebar'} ${over ? 'covered' : artifact ? 'split' : ''}`} style={{ '--artifact': `${width}px` } as CSSProperties}>
      {(sidebar || isPhone) && <Sidebar away={!sidebar} onHide={hideList} onSettings={() => setSettings(true)} />}
      {(sidebar || isPhone) && <div className="scrim" onClick={hideList} />}
      <main inert={over || (isPhone && sidebar)}>
        <header className="top drag">
          {(!sidebar || isPhone) && <>
            <button className="icon" aria-label="Show sidebar" title={`Show sidebar (${shortcut('B')})`} onClick={() => setSidebar(true)}><PanelLeft size={18} /></button>
            {!isPhone && startNew}
          </>}
          <ModelPicker />
          <span className="grow" />
          {!chat.code && (!started || chat.temporary) && <button className="icon" aria-label="Temporary chat" aria-pressed={chat.temporary}
            title={chat.temporary ? 'Leave temporary chat' : 'Temporary chat: not saved'} onClick={() => startNewChat(!chat.temporary)}><Ghost size={18} /></button>}
          <Boundary resetOn={[chat]} fallback={null}><ArtifactsButton /></Boundary>
          {isPhone && started && <>{startNew}<OpenChatMenu /></>}
        </header>
        <Boundary resetOn={[chat.key]} fallback={<Broken className="center" />}><ChatView /></Boundary>
      </main>
      {artifact && <Boundary fallback={<Broken className="artifact center" />}>
        {!over && <Divider width={width} most={room - CHAT} onChange={(to) => setWanted(Math.max(ARTIFACT, Math.min(to, room - CHAT)))} />}
        <ArtifactPanel over={over} />
      </Boundary>}
      {settings && <SettingsDialog onClose={() => setSettings(false)} />}
      <div className="toast-area" role="status">{toast && <div className="toast">{toast}</div>}</div>
    </div>
  )
}
