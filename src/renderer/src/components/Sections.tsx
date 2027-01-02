import { ChevronRight, Ellipsis, Pencil, Plus, SquarePen, Trash2 } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react'
import { mayDelete, sectionsOf, type Folder, type Section } from '../../../shared/folders'
import { isPhone } from '../lib/platform'
import { createSection, deleteSection, loadMoreInSection, moveChat, renameSection, startNewChat, toggleSection, useStore } from '../lib/store'
import { Item, NameInput } from './ChatItem'
import { Confirm, Popup } from './ui'

/** The chat being dragged, and the section it was dragged from (null for none, left out if we can't tell). */
interface Dragged { id: string; from?: string | null }
interface Drag {
  chat: Dragged | null
  /** The section it is over, or null for the chats that aren't in one. */
  over?: string | null
  hover: (over?: string | null) => void
  start: (chat: Dragged) => void
  end: () => void
}
export const Dragging = createContext<Drag>({ chat: null, hover: () => {}, start: () => {}, end: () => {} })

export function DragArea({ children }: { children: ReactNode }) {
  const [chat, setChat] = useState<Dragged | null>(null)
  const [over, hover] = useState<string | null>()
  const drag = useMemo(() => ({
    chat, over, hover,
    // Changing the page while a drag is starting would end it.
    start: (dragged: Dragged) => { setTimeout(() => setChat(dragged)) },
    end: () => { setChat(null); hover(undefined) }
  }), [chat, over])
  useEffect(() => {
    if (!chat) return
    // In case the chat left the list while it was dragged, because then nobody says that the drag has ended.
    addEventListener('pointerdown', drag.end)
    return () => removeEventListener('pointerdown', drag.end)
  }, [chat])
  return <Dragging value={drag}>{children}</Dragging>
}

/** Lets chats be dropped on a section, or on the chats without one (null). */
function useDrop(folderId: string | null, allowed = true): { over: boolean; events: object } {
  const { chat, over, hover, end } = useContext(Dragging)
  const accepts = !!chat && allowed && chat.from !== folderId
  return {
    over: accepts && over === folderId,
    events: chat ? {
      onDragOver: (e: DragEvent) => {
        // Not for the section around this one either.
        e.stopPropagation()
        hover(accepts ? folderId : undefined)
        if (accepts) { e.preventDefault(); e.dataTransfer.dropEffect = 'move' }
      },
      onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hover(undefined) },
      onDrop: (e: DragEvent) => {
        e.stopPropagation()
        e.preventDefault()
        end()
        if (accepts) void moveChat(chat.id, folderId)
      }
    } : {}
  }
}

/** The chats that aren't in a section. While a chat is dragged there is always a place here to drop it. */
export function NoSection({ children }: { children: ReactNode }) {
  const { chat } = useContext(Dragging)
  const { over, events } = useDrop(null)
  return (
    <div className={over ? 'drop' : ''} {...events}>
      {chat && chat.from !== null && <p className="drop-hint">Drop here for no section</p>}
      {children}
    </div>
  )
}

export function Sections({ folders, pins }: { folders: Folder[]; pins: Set<string> }) {
  const [adding, setAdding] = useState(false)
  const sections = useMemo(() => sectionsOf(folders), [folders])
  return (
    <section aria-label="Sections">
      <div className="sections-head">
        <h3>Sections</h3>
        <button className="icon small" aria-label="New section" title="New section" onClick={() => setAdding(true)}><Plus size={15} /></button>
      </div>
      {adding && <NameInput label="Section name" onDone={(name) => { setAdding(false); void createSection(name) }} />}
      {sections.map((section) => <SectionView key={section.id} section={section} pins={pins} />)}
    </section>
  )
}

function SectionView({ section, pins }: { section: Section; pins: Set<string> }) {
  const { id, name, is_expanded: open, write_access: writable, sections } = section
  const list = useStore((s) => s.folderChats[id])
  const deletable = useStore((s) => mayDelete(section, s.app?.user))
  const { over, events } = useDrop(id, writable)
  const [doing, setDoing] = useState<'rename' | 'delete' | null>(null)
  const done = (): void => setDoing(null)
  const chats = list?.items.filter((item) => !pins.has(item.id)) ?? []
  return (
    <div className={`section ${over ? 'drop' : ''}`} {...events}>
      {doing === 'rename'
        ? <NameInput label="Section name" value={name} onDone={(to) => { done(); if (to !== name) void renameSection(id, to) }} />
        : <div className="chat-item section-head">
          <button className="chat-title" aria-expanded={open} title={name} onClick={() => toggleSection(id)}><ChevronRight size={14} /><span>{name}</span></button>
          {writable && <button className="icon small reveal" aria-label={`New chat in ${name}`} title={`New chat in ${name}`} onClick={() => {
            startNewChat(false, id)
            // So that the chat shows up where it was started.
            if (!open) void toggleSection(id)
          }}><SquarePen size={15} /></button>}
          {(writable || deletable) && <Popup label={`Options for section ${name}`} className="item-menu" panelClass="menu" button={<Ellipsis size={16} />}>
            {(close) => <>
              {writable && <button onClick={() => { close(); setDoing('rename') }}><Pencil size={15} /> Rename</button>}
              {deletable && <button className="danger" onClick={() => { close(); setDoing('delete') }}><Trash2 size={15} /> Delete</button>}
            </>}
          </Popup>}
        </div>}
      {open && <div className="section-body">
        {sections.map((inner) => <SectionView key={inner.id} section={inner} pins={pins} />)}
        {chats.map((item) => <Item key={item.id} item={item} folderId={id} />)}
        {list?.error
          ? <p className="hint">Couldn't load these chats. {list.error} <button className="link" onClick={() => loadMoreInSection(id)}>Try again</button></p>
          : list?.more ? <button className="link more" onClick={() => loadMoreInSection(id)}>Show more</button>
          : list && !list.items.length && !sections.length && <p className="hint">{writable && !isPhone ? 'No chats yet. Drag one here.' : 'No chats yet.'}</p>}
      </div>}
      {doing === 'delete' && <Confirm title={`Delete "${name}"?`} action="Delete section" onConfirm={() => deleteSection(id)} onClose={done}
        text={sections.length
          ? `The sections inside it are deleted too. All their chats are kept and go back to your other chats, but any tasks and memories in these folders are deleted. This can't be undone.`
          : `Its chats are kept and go back to your other chats, but any tasks and memories in this folder are deleted. This can't be undone.`} />}
    </div>
  )
}
