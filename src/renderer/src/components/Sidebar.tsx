import { AppWindow, ArrowLeft, CodeXml, PanelLeft, Search, Settings, SquarePen, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { codeChats, currentChat, loadMoreChats, loadMoreInCode, refreshChats, searchChats, showCode, startNewChat, useStore, type ChatItem } from '../lib/store'
import { hasShortcutKey, shortcut } from '../lib/platform'
import { ArtifactList } from './ArtifactList'
import { Item } from './ChatItem'
import { DragArea, NoSection, Sections } from './Sections'
import { Loading } from './ui'
import { UpdateBanner } from './Updates'

function groupByDate(chats: ChatItem[]): [string, ChatItem[]][] {
  const midnight = new Date().setHours(0, 0, 0, 0)
  const day = 86_400_000
  const label = (time: number): string => {
    if (time >= midnight) return 'Today'
    if (time >= midnight - day) return 'Yesterday'
    if (time >= midnight - 7 * day) return 'Previous 7 days'
    if (time >= midnight - 30 * day) return 'Previous 30 days'
    return new Date(time).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
  }
  const groups = new Map<string, ChatItem[]>()
  for (const chat of chats) {
    const key = label(chat.updated_at * 1000)
    groups.set(key, [...(groups.get(key) ?? []), chat])
  }
  return [...groups]
}

/** On a phone it stays where it was while it is `away`, out of sight. */
export function Sidebar({ away, onHide, onSettings }: { away: boolean; onHide: () => void; onSettings: () => void }) {
  const { pinned, chats, moreChats, chatsKnown, chatsError, folders, codeFolders, folderChats } = useStore((s) => s)
  const code = useStore((s) => !!currentChat(s).code)
  const user = useStore((s) => s.app?.user)
  const serverName = useStore((s) => s.app?.server?.config.name)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ChatItem[] | null>(null)
  const [artifacts, setArtifacts] = useState(false)
  const searchBox = useRef<HTMLInputElement>(null)

  // What was looked for on one side isn't on the other.
  useEffect(() => setQuery(''), [code])
  useEffect(() => {
    if (!query.trim()) return setResults(null)
    let stale = false
    const timer = setTimeout(async () => {
      const found = await searchChats(query.trim()).catch(() => [])
      if (!stale) setResults(found)
    }, 250)
    return () => { stale = true; clearTimeout(timer) }
  }, [query, code])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (hasShortcutKey(e) && e.key === 'k') { e.preventDefault(); focus() }
    }
    const focus = (): void => {
      setArtifacts(false)
      setTimeout(() => searchBox.current?.focus()) // Once it is there.
    }
    addEventListener('keydown', onKey)
    addEventListener('search:focus', focus)
    return () => { removeEventListener('keydown', onKey); removeEventListener('search:focus', focus) }
  }, [])

  const pins = useMemo(() => new Set(pinned.map((c) => c.id)), [pinned])
  const groups = useMemo(() => groupByDate(chats.filter((c) => !pins.has(c.id))), [chats, pins])

  const inCode = useMemo(() => codeChats({ codeFolders, folderChats }), [codeFolders, folderChats])
  const loading = !chatsKnown || (code && codeFolders.some((id) => !folderChats[id]))

  return (
    <nav className="sidebar" inert={away} aria-label={artifacts ? 'Artifacts' : code ? 'Code' : 'Chats'}>
      <div className="sidebar-top drag">
        <button className="icon" aria-label="Hide sidebar" title={`Hide sidebar (${shortcut('B')})`} onClick={onHide}><PanelLeft size={18} /></button>
      </div>
      <button className="new-chat" onClick={() => startNewChat()} title={`New chat (${shortcut('N')})`}><SquarePen size={17} /> New chat</button>
      {artifacts ? <ArtifactList onBack={() => setArtifacts(false)} /> : <>
        {code ? <button className="new-chat" onClick={() => showCode(false)}><ArrowLeft size={17} /> Back to chats</button> : <>
          <button className="new-chat" onClick={() => setArtifacts(true)}><AppWindow size={17} /> Artifacts</button>
          <button className="new-chat" onClick={() => showCode(true)}><CodeXml size={17} /> Code</button>
        </>}
        <div className="search">
          <Search size={15} />
          <input ref={searchBox} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={code ? 'Search Code' : 'Search chats'} aria-label={code ? 'Search Code' : 'Search chats'}
            onKeyDown={(e) => { if (e.key === 'Escape') { setQuery(''); e.currentTarget.blur() } }} />
          {query && <button className="icon small" aria-label="Clear search" onClick={() => setQuery('')}><X size={14} /></button>}
        </div>
        <div className="chat-list" onScroll={(e) => {
          const el = e.currentTarget
          if (!results && !code && el.scrollHeight - el.scrollTop - el.clientHeight < 300) void loadMoreChats()
        }}>
          {results ? <Group label={results.length ? 'Results' : `Nothing matches "${query.trim()}"`} items={results} /> : code ? <>
            {groupByDate(inCode.items).map(([label, items]) => <Group key={label} label={label} items={items} />)}
            {!inCode.items.length && !inCode.error && !chatsError && (loading ? <Loading label="Loading your chats" /> : <p className="hint">Chats with the coding agent on your machine will show up here.</p>)}
            {(inCode.error || chatsError) && <p className="hint">Couldn't load your chats. {inCode.error || chatsError} <button className="link" onClick={() => refreshChats()}>Try again</button></p>}
            {inCode.more && !inCode.error && <button className="link more" onClick={() => loadMoreInCode()}>Show older chats</button>}
          </> : <DragArea>
            {pinned.length > 0 && <Group label="Pinned" items={pinned} pinned />}
            {folders && <Sections folders={folders} pins={pins} />}
            <NoSection>{groups.map(([label, items]) => <Group key={label} label={label} items={items} folderId={null} />)}</NoSection>
            {!pinned.length && !chats.length && !folders?.length && !chatsError && (loading ? <Loading label="Loading your chats" /> : <p className="hint">Your chats will show up here, along with any you've had in the web page.</p>)}
            {chatsError && <p className="hint">Couldn't load your chats. {chatsError} <button className="link" onClick={() => refreshChats()}>Try again</button></p>}
            {moreChats && <button className="link more" onClick={() => loadMoreChats()}>Show older chats</button>}
          </DragArea>}
        </div>
      </>}
      <UpdateBanner />
      <button className="account" onClick={onSettings} title={`Settings (${shortcut(',')})`}>
        <span className="avatar">{(user?.name || '?').slice(0, 1).toUpperCase()}</span>
        <span className="who"><b>{user?.name}</b><small>{serverName}</small></span>
        <Settings size={17} />
      </button>
    </nav>
  )
}

function Group({ label, items, pinned, folderId }: { label: string; items: ChatItem[]; pinned?: boolean; folderId?: null }) {
  return <section><h3>{label}</h3>{items.map((item) => <Item key={item.id} item={item} pinned={pinned} folderId={folderId} />)}</section>
}
