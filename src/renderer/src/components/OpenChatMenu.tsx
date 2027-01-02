import { TextSearch } from 'lucide-react'
import { useState } from 'react'
import { currentChat, listed, renameChat, useStore } from '../lib/store'
import { ChatMenu } from './ChatItem'
import { Dialog } from './ui'

/** On a phone: what the desktop has menus and shortcuts for, and what the list offers for the chat in view. */
export function OpenChatMenu() {
  const { id, title } = useStore(currentChat)
  const pinned = useStore((s) => s.pinned.some((chat) => chat.id === id))
  const item = useStore((s) => (id ? listed(id, s) : undefined))
  const [renaming, setRenaming] = useState(false)
  if (!id) return null // Not saved yet, or never will be.
  const name = item?.title ?? title
  return <>
    <ChatMenu item={item ?? { id, title, updated_at: 0 }} pinned={pinned} onRename={() => setRenaming(true)} className="chat-menu">
      {(close) => <button onClick={() => { close(); dispatchEvent(new Event('find:open')) }}><TextSearch size={15} /> Find in this chat</button>}
    </ChatMenu>
    {renaming && <Dialog title="Rename this chat" className="confirm" onClose={() => setRenaming(false)}>
      <form method="dialog" onSubmit={(e) => {
        const to = String(new FormData(e.currentTarget).get('name')).trim()
        if (to && to !== name) void renameChat(id, to)
      }}>
        {/* React's own `autoFocus` comes too early for a dialog, which goes by the attribute. */}
        <input name="name" ref={(box) => box?.setAttribute('autofocus', '')} defaultValue={name} aria-label="Chat name" onFocus={(e) => e.target.select()} />
        <div className="actions">
          <button type="button" className="button" onClick={() => setRenaming(false)}>Cancel</button>
          <button className="button primary">Rename</button>
        </div>
      </form>
    </Dialog>}
  </>
}
