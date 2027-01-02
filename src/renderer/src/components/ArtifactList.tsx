import { ArrowLeft, Ellipsis, Search, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Artifact } from '../../../shared/artifacts'
import { isPhone } from '../lib/platform'
import { deleteArtifact, mayDelete, openWithChat, searchArtifacts, useStore } from '../lib/store'
import { Confirm, Loading, Popup } from './ui'

/** How many the server sends at a time. */
const PAGE = 60

/** Every artifact this person can open, in place of the list of chats. */
export function ArtifactList({ onBack }: { onBack: () => void }) {
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ items: Artifact[]; total: number } | null>(null)
  const [error, setError] = useState('')
  const open = useStore((s) => s.artifact)
  const wanted = useRef(0)

  const load = useCallback(async (page: number, before: Artifact[] = []) => {
    const turn = ++wanted.current
    try {
      const { items, total } = await searchArtifacts(query.trim(), page)
      if (turn !== wanted.current) return
      setFound({ items: [...new Map([...before, ...items].map((item) => [item.id, item])).values()], total })
      setError('')
    } catch (e) {
      if (turn === wanted.current) setError(e instanceof Error ? e.message : String(e))
    }
  }, [query])

  // The one that is open may be new, renamed or gone.
  useEffect(() => {
    const timer = setTimeout(load, query ? 250 : 0, 1)
    return () => clearTimeout(timer)
  }, [load, open?.id, open?.title, open?.problem])
  useEffect(() => {
    const again = (): void => void load(1)
    addEventListener('focus', again)
    return () => removeEventListener('focus', again)
  }, [load])

  return <>
    <button className="new-chat" onClick={onBack}><ArrowLeft size={17} /> Back to chats</button>
    <div className="search">
      <Search size={15} />
      <input autoFocus={!isPhone} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search artifacts" aria-label="Search artifacts"
        onKeyDown={(e) => { if (e.key === 'Escape') setQuery('') }} />
      {query && <button className="icon small" aria-label="Clear search" onClick={() => setQuery('')}><X size={14} /></button>}
    </div>
    <div className="chat-list">
      <section>
        <h3>Artifacts</h3>
        {error ? <p className="hint" role="alert">{error} <button className="link" onClick={() => load(1)}>Try again</button></p> : <>
          {!found && <Loading label="Loading the artifacts" />}
          {found?.items.map((item) => (
            <Item key={item.id} item={item} active={open?.id === item.id} onDeleted={() =>
              setFound((now) => now && { items: now.items.filter((other) => other.id !== item.id), total: now.total - 1 })} />
          ))}
          {found && !found.items.length && <p className="hint">{query.trim() ? `Nothing matches "${query.trim()}".` : 'Pages and small apps that a model saves for you will show up here.'}</p>}
          {found && found.items.length < found.total && <button className="link more" onClick={() => load(Math.floor(found.items.length / PAGE) + 1, found.items)}>Show more</button>}
        </>}
      </section>
    </div>
  </>
}

function Item({ item, active, onDeleted }: { item: Artifact; active: boolean; onDeleted: () => void }) {
  const me = useStore((s) => s.app?.user?.id)
  const deletable = useStore((s) => mayDelete(item, s))
  const [deleting, setDeleting] = useState(false)
  return (
    <div className={`chat-item ${active ? 'active' : ''}`}>
      <button className="chat-title" aria-current={active} title={item.title} onClick={() => openWithChat(item)}>
        {item.title}{item.user?.name && item.user_id !== me && <small> · {item.user.name}</small>}
      </button>
      {deletable && <Popup label={`Options for ${item.title}`} className="item-menu" panelClass="menu" button={<Ellipsis size={16} />}>
        {(close) => <button className="danger" onClick={() => { close(); setDeleting(true) }}><Trash2 size={15} /> Delete</button>}
      </Popup>}
      {deleting && <Confirm title="Delete this artifact?" action="Delete artifact" onClose={() => setDeleting(false)}
        text={`"${item.title}" and everything saved in it will be deleted from the server, for everyone who can open it. The chat it is from stays. This can't be undone.`}
        onConfirm={async () => { if (await deleteArtifact(item)) onDeleted() }} />}
    </div>
  )
}
