import { ArrowLeft, Search, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Artifact } from '../../../shared/artifacts'
import { openArtifact, searchArtifacts, useStore } from '../lib/store'

/** Every artifact this person can open, in place of the list of chats. */
export function ArtifactList({ onBack }: { onBack: () => void }) {
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<{ items: Artifact[]; total: number; pages: number } | null>(null)
  const [error, setError] = useState('')
  const me = useStore((s) => s.app?.user?.id)
  const open = useStore((s) => s.artifact)
  const wanted = useRef(0)

  const load = useCallback(async (pages: number, before: Artifact[] = []) => {
    const turn = ++wanted.current
    try {
      const { items, total } = await searchArtifacts(query.trim(), pages)
      if (turn !== wanted.current) return
      setFound({ items: [...new Map([...before, ...items].map((item) => [item.id, item])).values()], total, pages })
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
      <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search artifacts" aria-label="Search artifacts"
        onKeyDown={(e) => { if (e.key === 'Escape') setQuery('') }} />
      {query && <button className="icon small" aria-label="Clear search" onClick={() => setQuery('')}><X size={14} /></button>}
    </div>
    <div className="chat-list">
      <section>
        <h3>Artifacts</h3>
        {error ? <p className="hint" role="alert">{error} <button className="link" onClick={() => load(1)}>Try again</button></p> : <>
          {found?.items.map((item) => (
            <div key={item.id} className={`chat-item ${open?.id === item.id ? 'active' : ''}`}>
              <button className="chat-title" aria-current={open?.id === item.id} title={item.title} onClick={() => openArtifact(item.id, item.title)}>
                {item.title}{item.user?.name && item.user_id !== me && <small> · {item.user.name}</small>}
              </button>
            </div>
          ))}
          {found && !found.items.length && <p className="hint">{query.trim() ? `Nothing matches "${query.trim()}".` : 'Pages and small apps that a model saves for you will show up here.'}</p>}
          {found && found.items.length < found.total && <button className="link more" onClick={() => load(found.pages + 1, found.items)}>Show more</button>}
        </>}
      </section>
    </div>
  </>
}
