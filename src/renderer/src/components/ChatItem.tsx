import { Archive, Check, Download, Ellipsis, FolderInput, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'
import { useContext, useEffect, useState, type ReactNode } from 'react'
import { flatten, sectionsOf } from '../../../shared/folders'
import {
  archiveChat, currentChat, deleteChat, exportChat, folderOf, moveChat, openChat, renameChat, togglePin, useStore, type ChatItem, type State
} from '../lib/store'
import { isPhone } from '../lib/platform'
import { Dragging } from './Sections'
import { Confirm, Dialog, Popup } from './ui'

/** A chat in the sidebar. `folderId` is the section it is in, null for none, and left out if the list doesn't tell. */
export function Item({ item, pinned, folderId }: { item: ChatItem; pinned?: boolean; folderId?: string | null }) {
  const active = useStore((s) => s.open[s.current]?.id === item.id)
  const answering = useStore((s) => Object.values(s.open).some((c) => c.id === item.id && c.streaming))
  const hasSections = useStore(canMove)
  const { start, end } = useContext(Dragging)
  const [renaming, setRenaming] = useState(false)

  if (renaming) {
    return <NameInput label="Chat name" value={item.title} onDone={(title) => { setRenaming(false); if (title !== item.title) void renameChat(item.id, title) }} />
  }
  return (
    <div className={`chat-item ${active ? 'active' : ''}`}>
      <button className="chat-title" aria-current={active} onClick={() => openChat(item.id)} onDoubleClick={isPhone ? undefined : () => setRenaming(true)} title={item.title}
        draggable={hasSections && !isPhone} onDragStart={(e) => {
          // A type of its own, so that nothing else, such as the message box, takes it for text.
          e.dataTransfer.setData('application/x-webui-chat', item.id)
          e.dataTransfer.effectAllowed = 'move'
          start({ id: item.id, from: folderId })
        }} onDragEnd={end}>
        {item.title}
      </button>
      {answering && <span className="dot" title="Answering" />}
      <ChatMenu item={item} pinned={pinned} folderId={folderId} onRename={() => setRenaming(true)} className="item-menu" />
    </div>
  )
}

/** A list shows either the chats in Code or the others. Those in Code are neither pinned nor moved: they'd be out of sight. */
const canMove = (s: State): boolean => !!s.folders?.length && !currentChat(s).code

/** What can be done with a chat. `children` are more of that, at the top. */
export function ChatMenu({ item, pinned, folderId, onRename, className, children }: {
  item: ChatItem; pinned?: boolean; folderId?: string | null; onRename: () => void; className: string; children?: (close: () => void) => ReactNode
}) {
  const code = useStore((s) => !!currentChat(s).code)
  const movable = useStore(canMove)
  const [doing, setDoing] = useState<'move' | 'delete' | null>(null)
  const done = (): void => setDoing(null)
  return <>
    <Popup label={`Options for ${item.title}`} className={className} panelClass="menu" button={<Ellipsis size={16} />}>
      {(close) => <>
        {children?.(close)}
        {!code && <button onClick={() => { close(); void togglePin(item.id) }}>{pinned ? <><PinOff size={15} /> Unpin</> : <><Pin size={15} /> Pin</>}</button>}
        <button onClick={() => { close(); onRename() }}><Pencil size={15} /> Rename</button>
        {movable && <button onClick={() => { close(); setDoing('move') }}><FolderInput size={15} /> Move to section…</button>}
        <button onClick={() => { close(); void exportChat(item.id) }}><Download size={15} /> Export</button>
        <button onClick={() => { close(); void archiveChat(item.id) }}><Archive size={15} /> Archive</button>
        <button className="danger" onClick={() => { close(); setDoing('delete') }}><Trash2 size={15} /> Delete</button>
      </>}
    </Popup>
    {doing === 'move' && <MoveDialog item={item} folderId={folderId} onClose={done} />}
    {doing === 'delete' && <Confirm title="Delete this chat?" text={`"${item.title}" will be deleted from the server, so it disappears everywhere. This can't be undone.`}
      action="Delete chat" onConfirm={() => deleteChat(item.id)} onClose={done} />}
  </>
}

function MoveDialog({ item, folderId, onClose }: { item: ChatItem; folderId?: string | null; onClose: () => void }) {
  const folders = useStore((s) => s.folders)
  const [now, setNow] = useState(folderId)
  useEffect(() => {
    if (folderId !== undefined) return
    let stale = false
    folderOf(item.id).then((id) => { if (!stale) setNow(id) }, () => {})
    return () => { stale = true }
  }, [item.id, folderId])
  const choices = [
    { id: null, name: 'No section', depth: 0 },
    ...flatten(sectionsOf(folders ?? [])).filter(({ section }) => section.write_access).map(({ section: { id, name }, depth }) => ({ id, name, depth }))
  ]
  return (
    <Dialog title={`Move "${item.title}"`} onClose={onClose} className="confirm">
      <div className="options">
        {choices.map(({ id, name, depth }) => (
          <button key={id} style={{ paddingLeft: 10 + depth * 16 }} aria-current={id === now}
            onClick={() => { onClose(); if (id !== now) void moveChat(item.id, id) }}>
            <span>{name}</span>{id === now && <Check size={16} />}
          </button>
        ))}
      </div>
    </Dialog>
  )
}

/** Enter and clicking elsewhere keep what was typed, Escape doesn't. */
export function NameInput({ label, value = '', onDone }: { label: string; value?: string; onDone: (name: string) => void }) {
  return <input className="rename" autoFocus defaultValue={value} aria-label={label} placeholder={label} onFocus={(e) => e.target.select()}
    onBlur={(e) => onDone(e.target.value.trim())}
    onKeyDown={(e) => {
      if (e.key === 'Enter') e.currentTarget.blur()
      if (e.key === 'Escape') { e.currentTarget.value = value; e.currentTarget.blur() }
    }} />
}
