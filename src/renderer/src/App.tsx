import { Ghost, LoaderCircle, PanelLeft, SquarePen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Boundary } from './components/Boundary'
import { ChatView } from './components/ChatView'
import { ModelPicker } from './components/ModelPicker'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar } from './components/Sidebar'
import { SignIn } from './components/SignIn'
import { hasShortcutKey, shortcut } from './lib/platform'
import { catchUp, currentChat, startNewChat, useStore } from './lib/store'

const NARROW = 760

export function App() {
  const phase = useStore((s) => s.phase)
  const textSize = useStore((s) => s.app?.settings.textSize ?? 'medium')
  useEffect(() => { document.documentElement.dataset.text = textSize }, [textSize])
  if (phase === 'loading') return <div className="splash drag"><LoaderCircle className="spin" /></div>
  return (
    <Boundary resetOn={[phase]} fallback={<Broken className="splash" />}>
      {phase === 'sign-in' ? <SignIn /> : <Workspace />}
    </Boundary>
  )
}

function Broken({ className }: { className: string }) {
  return (
    <div className={`${className} drag`} role="alert">
      <div>Something went wrong here. <button className="link" onClick={() => location.reload()}>Reload the window</button></div>
    </div>
  )
}

function Workspace() {
  const [sidebar, setSidebar] = useState(() => innerWidth >= NARROW && localStorage.getItem('sidebar') !== 'hidden')
  const [settings, setSettings] = useState(false)
  const chat = useStore(currentChat)
  const toast = useStore((s) => s.toast)
  const started = Object.keys(chat.history.messages).length > 0 || !!chat.id

  useEffect(() => localStorage.setItem('sidebar', sidebar ? 'shown' : 'hidden'), [sidebar])
  useEffect(() => window.app.onCommand((command) => {
    if (command === 'new-chat') startNewChat()
    if (command === 'settings') setSettings(true)
    if (command === 'toggle-sidebar') setSidebar((on) => !on)
    if (command === 'search') {
      setSidebar(true)
      setTimeout(() => dispatchEvent(new Event('search:focus'))) // Once the sidebar is there.
    }
    if (command === 'focus-composer') dispatchEvent(new Event('composer:focus'))
  }), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (hasShortcutKey(e) && e.key === 'b') { e.preventDefault(); setSidebar((on) => !on) }
    }
    addEventListener('keydown', onKey)
    addEventListener('focus', catchUp)
    return () => { removeEventListener('keydown', onKey); removeEventListener('focus', catchUp) }
  }, [])
  useEffect(() => {
    const narrow = matchMedia(`(max-width: ${NARROW - 1}px)`)
    const change = (): void => { if (narrow.matches) setSidebar(false) }
    narrow.addEventListener('change', change)
    return () => narrow.removeEventListener('change', change)
  }, [])
  // On a narrow window the list covers the chat, so get it out of the way once something is picked.
  useEffect(() => { if (innerWidth < NARROW) setSidebar(false) }, [chat.key])

  return (
    <div className={`workspace ${sidebar ? '' : 'no-sidebar'}`}>
      {sidebar && <Sidebar onHide={() => setSidebar(false)} onSettings={() => setSettings(true)} />}
      {sidebar && <div className="scrim" onClick={() => setSidebar(false)} />}
      <main>
        <header className="top drag">
          {!sidebar && <>
            <button className="icon" aria-label="Show sidebar" title={`Show sidebar (${shortcut('B')})`} onClick={() => setSidebar(true)}><PanelLeft size={18} /></button>
            <button className="icon" aria-label="New chat" title={`New chat (${shortcut('N')})`} onClick={() => startNewChat()}><SquarePen size={18} /></button>
          </>}
          <ModelPicker />
          <span className="grow" />
          {(!started || chat.temporary) && <button className="icon" aria-label="Temporary chat" aria-pressed={chat.temporary}
            title={chat.temporary ? 'Leave temporary chat' : 'Temporary chat: not saved'} onClick={() => startNewChat(!chat.temporary)}><Ghost size={18} /></button>}
        </header>
        <Boundary resetOn={[chat.key]} fallback={<Broken className="center" />}><ChatView /></Boundary>
      </main>
      {settings && <SettingsDialog onClose={() => setSettings(false)} />}
      <div className="toast-area" role="status">{toast && <div className="toast">{toast}</div>}</div>
    </div>
  )
}
