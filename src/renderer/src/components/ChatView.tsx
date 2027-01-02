import { ArrowDown, LoaderCircle } from 'lucide-react'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { siblings, thread } from '../../../shared/chat'
import { isPhone } from '../lib/platform'
import { currentChat, openChat, retrySave, sectionFor, useStore, type OpenChat } from '../lib/store'
import { leaveText, watch } from '../lib/touch'
import { Boundary } from './Boundary'
import { CodeGreeting, CodeNotice } from './Code'
import { Composer } from './Composer'
import { Find } from './Find'
import { MessageView } from './MessageView'
import { Tasks } from './Tasks'

/** `plain` leaves out what the small window for a quick question has no room for. */
export function ChatView({ plain = false }: { plain?: boolean }) {
  const chat = useStore(currentChat)
  const messages = useMemo(() => thread(chat.history), [chat.history])
  const gone = useStore((s) => !chat.code && !!chat.id && !chat.loading && !!chat.model && s.models.length > 0 && !s.models.some((m) => m.id === chat.model))
  const empty = !messages.length && !chat.loading && !chat.loadError
  const scroller = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  /** A finger moves the messages, or they still glide from that. Then nothing else does. */
  const held = useRef<{ from: number; gliding?: ReturnType<typeof setTimeout> } | null>(null)
  const glide = (): void => {
    clearTimeout(held.current!.gliding)
    held.current!.gliding = setTimeout(() => { held.current = null }, 150)
  }
  const finger = useCallback((e: TouchEvent): void => {
    if (!held.current) return
    if (e.type !== 'touchmove') glide()
    else if (isPhone && Math.abs(e.touches[0]!.clientY - held.current.from) > 16) leaveText()
  }, [])
  const [away, setAway] = useState(false)

  const toBottom = (smooth = false): void => {
    following.current = true
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: smooth ? 'smooth' : 'instant' })
  }
  useLayoutEffect(() => toBottom(), [chat.key, chat.loading])
  // A question just sent always comes into view; after that, stay put if the reader has scrolled up.
  useLayoutEffect(() => { if (chat.streaming) toBottom() }, [chat.streaming?.messageId])
  useLayoutEffect(() => {
    if (!column.current) return
    // Catches everything that makes the page longer, such as new words or pictures that finish loading, or the room for it smaller.
    // A message that is being changed stays where it is.
    const observer = new ResizeObserver(() => { if (following.current && !held.current && !column.current?.querySelector('textarea:focus')) toBottom() })
    observer.observe(column.current)
    if (scroller.current) observer.observe(scroller.current)
    return () => observer.disconnect()
  }, [empty])

  return (
    <div className={`chat ${empty ? 'empty' : ''}`} onClick={isPhone ? (e) => { if (!(e.target as Element).closest('.composer, button, a, input, textarea')) leaveText() } : undefined}>
      <Find key={chat.key} scroller={scroller} column={column} />
      {!empty && <div className="scroller" ref={scroller} onScroll={(e) => {
        const el = e.currentTarget
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        following.current = atBottom
        setAway(!atBottom)
        if (held.current?.gliding) glide()
      }} onTouchStart={(e) => {
        clearTimeout(held.current?.gliding)
        held.current = { from: e.touches[0]!.clientY }
        watch(e.nativeEvent, finger, { passive: true })
      }}>
        <div className="column" ref={column}>
          {chat.loading && <div className="center"><LoaderCircle className="spin" /></div>}
          {chat.loadError && <div className="center">Couldn't open this chat. {chat.loadError} <button className="link" onClick={() => openChat(chat.id!)}>Try again</button></div>}
          {messages.map((message, i) => {
            const live = chat.streaming?.messageId === message.id ? chat.streaming : null
            return (
              <Boundary key={message.id} resetOn={[message, live]} fallback={<article className="message"><div className="failure" role="alert">This message couldn't be shown.</div></article>}>
                <MessageView chatKey={chat.key} message={message} versions={siblings(chat.history, message)}
                  live={live} busy={!!chat.streaming} last={i === messages.length - 1} />
              </Boundary>
            )
          })}
        </div>
      </div>}
      <div className="dock">
        {empty && !plain && (chat.code ? <CodeGreeting chat={chat} /> : <Greeting chat={chat} />)}
        {away && !empty && <button className="to-bottom" aria-label="Go to the latest message" onClick={() => toBottom(true)}><ArrowDown size={17} /></button>}
        {chat.saveError && <div className="banner" role="alert">This chat isn't saved on the server. {chat.saveError} <button className="link" onClick={() => retrySave(chat.key)}>Try again</button></div>}
        {gone && <div className="banner" role="alert">This chat uses {chat.model}, which isn't available any more. <button className="link" onClick={(e) => { e.stopPropagation(); dispatchEvent(new Event('models:open')) }}>Pick another model</button></div>}
        {chat.code && <CodeNotice chat={chat} />}
        <Tasks chat={chat} />
        <Composer key={chat.key} chatKey={chat.key} />
        {!plain && (empty ? !chat.code && <Suggestions /> : <p className="fine">Models can make mistakes. Check anything important.</p>)}
      </div>
    </div>
  )
}

function Greeting({ chat }: { chat: OpenChat }) {
  const name = useStore((s) => s.app?.user?.name.split(' ')[0])
  const section = useStore((s) => sectionFor(chat, s)?.name)
  return chat.temporary
    ? <div className="greeting"><h1>Temporary chat</h1><p>This one won't be saved or show up in your list.</p></div>
    : <div className="greeting"><h1>Hello{name && name !== 'API' ? `, ${name}` : ''}</h1>{section && <p>This chat will be in "{section}".</p>}</div>
}

function Suggestions() {
  const all = useStore((s) => s.app?.server?.config.default_prompt_suggestions)
  const some = useMemo(() => [...(all ?? [])].filter((s) => s?.content).sort(() => Math.random() - 0.5).slice(0, 4), [all])
  return (
    <div className="suggestions">
      {some.map((s, i) => {
        const [title, detail] = Array.isArray(s.title) ? s.title : [s.title]
        return <button key={i} onClick={() => dispatchEvent(new CustomEvent('composer:use', { detail: s.content }))}><b>{title || s.content}</b> {detail}</button>
      })}
    </div>
  )
}
