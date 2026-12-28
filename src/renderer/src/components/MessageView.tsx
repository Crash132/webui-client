import { Brain, Check, ChevronLeft, ChevronRight, Copy, ExternalLink, FileText, MessageCircleQuestion, Pencil, RefreshCw, Wrench } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { blocksOf, citations, isImage, plainText, type Attachment, type Block, type Message } from '../../../shared/chat'
import { errorMessage } from '../../../shared/errors'
import { pendingQuestion } from '../../../shared/native'
import { fullTime, sentAt, shortTime } from '../../../shared/time'
import { answer, imageData, modelNameOf, send, showVersion, useStore, type Streaming } from '../lib/store'
import { Markdown } from './Markdown'
import { QuestionCard } from './QuestionCard'
import { Dialog } from './ui'

interface Props {
  chatKey: string
  message: Message
  versions: string[]
  /** Set while this reply is being written. */
  live: Streaming | null
  busy: boolean
  last: boolean
}

export const MessageView = memo((props: Props) =>
  props.message.role === 'user' ? <Question {...props} /> : <Answer {...props} />,
(a, b) => a.message === b.message && a.live === b.live && a.busy === b.busy && a.last === b.last && a.versions.join() === b.versions.join())

function Question({ chatKey, message, versions, busy, last }: Props) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(message.content)
  const files = message.files ?? []
  const submit = (): void => {
    if (!text.trim() && !files.length) return
    setEditing(false)
    void send(chatKey, text.trim(), files, message.parentId)
  }
  return (
    <article className="message question">
      {files.length > 0 && <div className="attachments">{files.map((file, i) => <FileView key={i} file={file} />)}</div>}
      {editing ? (
        <div className="edit">
          <textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} aria-label="Edit message" rows={Math.min(12, text.split('\n').length + 1)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(false)
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit()
            }} />
          <div className="actions">
            <button className="button" onClick={() => { setEditing(false); setText(message.content) }}>Cancel</button>
            <button className="button primary" onClick={submit}>Send</button>
          </div>
        </div>
      ) : message.content && <div className="bubble">{message.content}</div>}
      {!editing && <div className="tools">
        <SentAt timestamp={message.timestamp} />
        <Versions chatKey={chatKey} id={message.id} versions={versions} busy={busy} />
        <CopyButton text={message.content} />
        <button className="icon small" aria-label="Edit message" title="Edit" disabled={busy} onClick={() => { setText(message.content); setEditing(true) }}><Pencil size={15} /></button>
      </div>}
      {last && !busy && <div className="unanswered">No reply yet. <button className="link" onClick={() => answer(chatKey, message.id)}>Get a reply</button></div>}
    </article>
  )
}

function Answer({ chatKey, message, versions, live, busy, last }: Props) {
  const draft = live?.draft
  const modelName = useStore((s) => modelNameOf(s, message))
  const [shownSource, setShownSource] = useState<number | null>(null)
  const sources = useMemo(() => citations(draft?.sources ?? message.sources), [draft?.sources, message.sources])
  const highest = sources.at(-1)?.number ?? 0
  const blocks = useMemo<Block[]>(() => {
    if (!draft) return blocksOf(message)
    if (draft.output) return blocksOf({ ...message, output: draft.output, content: draft.text }, false)
    const body = blocksOf({ ...message, output: undefined, content: draft.text })
    return draft.reasoning
      ? [{ kind: 'reasoning', text: draft.reasoning, done: !!draft.reasoningEnded, seconds: draft.reasoningEnded && Math.max(1, Math.round((draft.reasoningEnded - draft.reasoningStarted!) / 1000)) }, ...body]
      : body
  }, [message, draft])
  const failure = message.error ? errorMessage(message.error, 'Something went wrong with this reply.') : ''
  const question = live && !live.stopping ? live.question ?? pendingQuestion(live.draft.output) : null
  const working = !!draft && !question && (!blocks.length || blocks.at(-1)!.kind === 'tool')
  const images = (message.files ?? []).filter(isImage)
  const source = sources.find((s) => s.number === shownSource)

  return (
    <article className="message answer" aria-busy={!!draft}>
      <div className="model-name">{modelName}</div>
      {blocks.map((block, i) => block.kind === 'text'
        ? <Markdown key={i} text={block.text} sources={highest} onCite={setShownSource} />
        : block.kind === 'reasoning' ? <Reasoning key={i} block={block} live={!!draft && !block.done} />
          : <Tool key={i} block={block} />)}
      {images.length > 0 && <div className="attachments">{images.map((file, i) => <FileView key={i} file={file} />)}</div>}
      {working && <Waiting startedAt={live!.startedAt} started={blocks.length > 0} />}
      {question && <QuestionCard key={question.id} messageId={message.id} question={question} />}
      {!draft && !blocks.length && !failure && !images.length && <div className="unanswered">No reply.</div>}
      {failure && <div className="failure" role="alert">{failure}</div>}
      {sources.length > 0 && !draft && <div className="sources">
        {sources.map((s) => <button key={s.number} onClick={() => setShownSource(s.number)} title={s.name}><b>{s.number}</b> {s.name}</button>)}
      </div>}
      {!draft && <div className={`tools ${last ? 'always' : ''}`}>
        <Versions chatKey={chatKey} id={message.id} versions={versions} busy={busy} />
        <CopyButton text={plainText(message)} />
        <button className="icon small" aria-label="Try again" title="Try again" disabled={busy || !message.parentId} onClick={() => answer(chatKey, message.parentId!)}><RefreshCw size={15} /></button>
        <SentAt timestamp={message.timestamp} />
      </div>}
      {source && <Dialog title={source.name} onClose={() => setShownSource(null)} className="source">
        {source.url && <button className="link" onClick={() => window.app.openExternal(source.url!)}>{source.url} <ExternalLink size={13} /></button>}
        {source.excerpts.map((text, i) => <blockquote key={i}>{text}</blockquote>)}
      </Dialog>}
    </article>
  )
}

function Tool({ block: { name, done, failed, input, result } }: { block: Extract<Block, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false)
  if (name === 'ask_user') return <div className="tool"><MessageCircleQuestion size={14} /> {done && !failed ? 'Asked you' : 'Question for you'}</div>
  const label = failed ? "Couldn't use" : done ? 'Used' : 'Using'
  const title = <><Wrench size={14} /> {label} {name.replace(/_/g, ' ')}{done || failed ? '' : '…'}</>
  if (!input && !result) return <div className="tool">{title}</div>
  return (
    <div className="tool details">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>{title} <ChevronRight size={14} className={open ? 'turned' : ''} /></button>
      {open && <div>
        {input && <pre aria-label="Given to the tool">{input}</pre>}
        {result && <pre aria-label="What the tool returned">{result.length > 5000 ? `${result.slice(0, 5000)}…` : result}</pre>}
      </div>}
    </div>
  )
}

function Reasoning({ block, live }: { block: Extract<Block, { kind: 'reasoning' }>; live: boolean }) {
  const [open, setOpen] = useState(false)
  const label = live ? 'Thinking…' : block.seconds ? `Thought for ${block.seconds} second${block.seconds === 1 ? '' : 's'}` : 'Thoughts'
  return (
    <div className="reasoning">
      <button aria-expanded={open} onClick={() => setOpen(!open)} className={live ? 'live' : ''}>
        <Brain size={15} /> {label} <ChevronRight size={14} className={open ? 'turned' : ''} />
      </button>
      {open && <div><Markdown text={block.text} /></div>}
    </div>
  )
}

/** Local models can take a while to load; past a few seconds, say so. */
function Waiting({ startedAt, started }: { startedAt: number; started: boolean }) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setElapsed(Math.round((Date.now() - startedAt) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [startedAt])
  return <div className="waiting-reply"><span className="pulse" />{!started && elapsed >= 8 && ` Waiting for the model to start, ${elapsed} s`}</div>
}

function Versions({ chatKey, id, versions, busy }: { chatKey: string; id: string; versions: string[]; busy: boolean }) {
  if (versions.length < 2) return null
  const at = versions.indexOf(id)
  return (
    <span className="versions">
      <button className="icon small" aria-label="Previous version" disabled={busy || at <= 0} onClick={() => showVersion(chatKey, versions[at - 1]!)}><ChevronLeft size={15} /></button>
      {at + 1} / {versions.length}
      <button className="icon small" aria-label="Next version" disabled={busy || at >= versions.length - 1} onClick={() => showVersion(chatKey, versions[at + 1]!)}><ChevronRight size={15} /></button>
    </span>
  )
}

/** Shown while the pointer is over the message. Its place in the row is always kept, so nothing moves. */
function SentAt({ timestamp }: { timestamp: unknown }) {
  const ref = useRef<HTMLTimeElement>(null)
  const date = sentAt(timestamp)
  const [, setLabel] = useState('')
  // "Today" may have become "Yesterday" since this was drawn.
  useEffect(() => {
    const message = ref.current?.closest('.message')
    const refresh = (): void => setLabel(shortTime(sentAt(timestamp)!))
    message?.addEventListener('pointerenter', refresh)
    return () => message?.removeEventListener('pointerenter', refresh)
  }, [timestamp])
  return date && <time ref={ref} className="sent-at" dateTime={date.toISOString()} title={fullTime(date)}>{shortTime(date)}</time>
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button className="icon small" aria-label="Copy" title="Copy" onClick={() => {
      void navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }}>{copied ? <Check size={15} /> : <Copy size={15} />}</button>
  )
}

export function FileView({ file }: { file: Attachment }) {
  const [source, setSource] = useState<string | null>(null)
  const [zoomed, setZoomed] = useState(false)
  const image = isImage(file)
  useEffect(() => { if (image) void imageData(file).then(setSource) }, [file])
  if (image && source) {
    return <>
      <button className="thumb" aria-label={`View ${file.name ?? 'image'}`} onClick={() => setZoomed(true)}><img src={source} alt={file.name ?? 'Attached image'} /></button>
      {zoomed && <Dialog title={file.name ?? 'Image'} onClose={() => setZoomed(false)} className="image"><img src={source} alt="" /></Dialog>}
    </>
  }
  return <span className="file"><FileText size={16} /> {file.name ?? (image ? 'Image' : 'File')}</span>
}
