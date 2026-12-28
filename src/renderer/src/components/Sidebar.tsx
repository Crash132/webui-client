import { Archive, Download, Ellipsis, PanelLeft, Pencil, Pin, PinOff, Search, Settings, SquarePen, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  archiveChat, deleteChat, exportChat, loadMoreChats, openChat, refreshChats, renameChat, searchChats, startNewChat, togglePin, useStore, type ChatItem
} from '../lib/store'
import { hasShortcutKey, shortcut } from '../lib/platform'
import { UpdateBanner } from './Updates'
import { Confirm, Popup } from './ui'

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

export function Sidebar({ onHide, onSettings }: { onHide: () => void; onSettings: () => void }) {
  const { pinned, chats, moreChats, chatsError } = useStore((s) => s)
  const user = useStore((s) => s.app?.user)
  const serverName = useStore((s) => s.app?.server?.config.name)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ChatItem[] | null>(null)
  const searchBox = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!query.trim()) return setResults(null)
    let stale = false
    const timer = setTimeout(async () => {
      const found = await searchChats(query.trim()).catch(() => [])
      if (!stale) setResults(found)
    }, 250)
    return () => { stale = true; clearTimeout(timer) }
  }, [query])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (hasShortcutKey(e) && e.key === 'k') { e.preventDefault(); focus() }
    }
    const focus = (): void => searchBox.current?.focus()
    addEventListener('keydown', onKey)
    addEventListener('search:focus', focus)
    return () => { removeEventListener('keydown', onKey); removeEventListener('search:focus', focus) }
  }, [])

  const groups = useMemo(() => {
    const pins = new Set(pinned.map((c) => c.id))
    return groupByDate(chats.filter((c) => !pins.has(c.id)))
  }, [chats, pinned])

  return (
    <nav className="sidebar" aria-label="Chats">
      <div className="sidebar-top drag">
        <button className="icon" aria-label="Hide sidebar" title={`Hide sidebar (${shortcut('B')})`} onClick={onHide}><PanelLeft size={18} /></button>
      </div>
      <button className="new-chat" onClick={() => startNewChat()} title={`New chat (${shortcut('N')})`}><SquarePen size={17} /> New chat</button>
      <div className="search">
        <Search size={15} />
        <input ref={searchBox} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats" aria-label="Search chats"
          onKeyDown={(e) => { if (e.key === 'Escape') { setQuery(''); e.currentTarget.blur() } }} />
        {query && <button className="icon small" aria-label="Clear search" onClick={() => setQuery('')}><X size={14} /></button>}
      </div>
      <div className="chat-list" onScroll={(e) => {
        const el = e.currentTarget
        if (!results && el.scrollHeight - el.scrollTop - el.clientHeight < 300) void loadMoreChats()
      }}>
        {results ? <Group label={results.length ? 'Results' : `Nothing matches "${query.trim()}"`} items={results} /> : <>
          {pinned.length > 0 && <Group label="Pinned" items={pinned} pinned />}
          {groups.map(([label, items]) => <Group key={label} label={label} items={items} />)}
          {!pinned.length && !chats.length && !chatsError && <p className="hint">Your chats will show up here, along with any you've had in the web page.</p>}
          {chatsError && <p className="hint">Couldn't load your chats. {chatsError} <button className="link" onClick={() => refreshChats()}>Try again</button></p>}
          {moreChats && <button className="link more" onClick={() => loadMoreChats()}>Show older chats</button>}
        </>}
      </div>
      <UpdateBanner />
      <button className="account" onClick={onSettings} title={`Settings (${shortcut(',')})`}>
        <span className="avatar">{(user?.name || '?').slice(0, 1).toUpperCase()}</span>
        <span className="who"><b>{user?.name}</b><small>{serverName}</small></span>
        <Settings size={17} />
      </button>
    </nav>
  )
}

function Group({ label, items, pinned = false }: { label: string; items: ChatItem[]; pinned?: boolean }) {
  return <section><h3>{label}</h3>{items.map((item) => <Item key={item.id} item={item} pinned={pinned} />)}</section>
}

function Item({ item, pinned }: { item: ChatItem; pinned: boolean }) {
  const active = useStore((s) => s.open[s.current]?.id === item.id)
  const answering = useStore((s) => Object.values(s.open).some((c) => c.id === item.id && c.streaming))
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)

  if (renaming) {
    return <input className="rename" autoFocus defaultValue={item.title} aria-label="Chat name" onFocus={(e) => e.target.select()}
      onBlur={(e) => { setRenaming(false); if (e.target.value.trim() !== item.title) void renameChat(item.id, e.target.value) }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') { e.currentTarget.value = item.title; e.currentTarget.blur() }
      }} />
  }
  return (
    <div className={`chat-item ${active ? 'active' : ''}`}>
      <button className="chat-title" aria-current={active} onClick={() => openChat(item.id)} onDoubleClick={() => setRenaming(true)} title={item.title}>
        {item.title}
      </button>
      {answering && <span className="dot" title="Answering" />}
      <Popup label={`Options for ${item.title}`} className="item-menu" panelClass="menu" button={<Ellipsis size={16} />}>
        {(close) => <>
          <button onClick={() => { close(); void togglePin(item.id) }}>{pinned ? <><PinOff size={15} /> Unpin</> : <><Pin size={15} /> Pin</>}</button>
          <button onClick={() => { close(); setRenaming(true) }}><Pencil size={15} /> Rename</button>
          <button onClick={() => { close(); void exportChat(item.id) }}><Download size={15} /> Export</button>
          <button onClick={() => { close(); void archiveChat(item.id) }}><Archive size={15} /> Archive</button>
          <button className="danger" onClick={() => { close(); setDeleting(true) }}><Trash2 size={15} /> Delete</button>
        </>}
      </Popup>
      {deleting && <Confirm title="Delete this chat?" text={`"${item.title}" will be deleted from the server, so it disappears everywhere. This can't be undone.`}
        action="Delete chat" onConfirm={() => deleteChat(item.id)} onClose={() => setDeleting(false)} />}
    </div>
  )
}
