import { AppWindow, Brain, Check, ChevronLeft, ChevronRight, Copy, ExternalLink, FileText, MessageCircleQuestion, Pencil, Play, RefreshCw, Share, Wrench } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { artifactsIn } from '../../../shared/artifacts'
import { blocksOf, citations, isImage, isVideo, partsOf, plainText, stepsSummary, thoughtFor, toolName, type Attachment, type Block, type Message, type Step } from '../../../shared/chat'
import { errorMessage } from '../../../shared/errors'
import { isCompacting, pendingQuestion } from '../../../shared/native'
import { labelOf, pagesOf, sectionsOf, type Page } from '../../../shared/sources'
import { fullTime, sentAt, shortTime } from '../../../shared/time'
import { citedIn } from '../lib/markdown'
import { isPhone } from '../lib/platform'
import { answer, imageData, modelNameOf, openArtifact, send, showVersion, useStore, watchVideo, type Streaming } from '../lib/store'
import { Markdown } from './Markdown'
import { QuestionCard } from './QuestionCard'
import { Sources } from './Sources'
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

/** A browser puts it at the start, and on a phone it takes a while to get it away from there. */
function cursorToEnd(box: HTMLTextAreaElement | null): void {
  if (!box) return
  box.setSelectionRange(box.value.length, box.value.length)
  box.scrollTop = box.scrollHeight
}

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
          <textarea autoFocus ref={isPhone ? cursorToEnd : undefined} value={text} onChange={(e) => setText(e.target.value)} aria-label="Edit message" rows={Math.min(12, text.split('\n').length + 1)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); setEditing(false) }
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
  const [source, setSource] = useState<Page | null>(null)
  const sources = useMemo(() => citations(draft?.sources ?? message.sources), [draft?.sources, message.sources])
  const pages = useMemo(() => pagesOf(sources), [sources])
  const highest = sources.at(-1)?.number ?? 0
  const blocks = useMemo<Block[]>(() => {
    if (!draft) return blocksOf(message)
    if (draft.output) return blocksOf({ ...message, output: draft.output, content: draft.text }, false)
    const body = blocksOf({ ...message, output: undefined, content: draft.text })
    return draft.reasoning
      ? [{ kind: 'reasoning', text: draft.reasoning, done: !!draft.reasoningEnded, seconds: draft.reasoningEnded && Math.max(1, Math.round((draft.reasoningEnded - draft.reasoningStarted!) / 1000)) }, ...body]
      : body
  }, [message, draft])
  const parts = useMemo(() => partsOf(blocks), [blocks])
  const sections = useMemo(() => draft || !pages.length ? []
    : sectionsOf(pages, new Set(parts.flatMap((part) => (part.kind === 'text' ? citedIn(part.text, highest) : [])))), [draft, pages, parts, highest])
  /** From a number in the text: only what was read under that number. */
  const cite = (number: number): void => {
    const page = pages.find((p) => p.numbers.includes(number))
    if (page) setSource({ ...page, excerpts: sources.filter((s) => s.number === number).flatMap((s) => s.excerpts) })
  }
  const artifacts = useMemo(() => artifactsIn(draft?.output ?? message.output), [draft?.output, message.output])
  const links = useStore((s) => s.links[message.id])
  const failure = message.error ? errorMessage(message.error, 'Something went wrong with this reply.') : ''
  const question = live && !live.stopping ? live.question ?? pendingQuestion(live.draft.output) : null
  const latest = parts.at(-1)
  const compacting = isCompacting(draft?.output)
  const working = !!draft && !question && (compacting || !latest || (latest.kind === 'steps' && latest.steps.at(-1)!.kind === 'tool'))
  const images = (message.files ?? []).filter(isImage)
  // The window's own protections let in pictures but no videos.
  const videos = (message.files ?? []).filter(isVideo)

  return (
    <article className="message answer" aria-busy={!!draft}>
      <div className="model-name">{modelName}</div>
      {parts.map((part, i) => part.kind === 'text'
        ? <Markdown key={i} text={part.text} sources={highest} onCite={cite} />
        : <Steps key={i} steps={part.steps} live={!!draft} />)}
      {images.length > 0 && <div className="attachments">{images.map((file, i) => <FileView key={i} file={file} />)}</div>}
      {videos.map((file, i) => <button key={i} className="artifact-card" onClick={() => watchVideo(chatKey, file)}>
        <Play size={20} /> <span><b>{file.name ?? 'Video'}</b><small>Watch in your browser</small></span>
      </button>)}
      {artifacts.map(({ id, title }) => <button key={id} className="artifact-card" onClick={() => openArtifact(id, title)}>
        <AppWindow size={20} /> <span><b>{title}</b><small>Open artifact</small></span>
      </button>)}
      {links?.map(({ url, label }) => <button key={url} className="artifact-card" title={url} onClick={() => window.app.openExternal(url)}>
        <ExternalLink size={20} /> <span><b>Open {/\./.test(label) ? label : `this ${label}`}</b><small>In your browser</small></span>
      </button>)}
      {working && <Waiting startedAt={live!.startedAt} started={blocks.length > 0} compacting={compacting} />}
      {question && <QuestionCard key={question.id} messageId={message.id} question={question} />}
      {!draft && !blocks.length && !failure && !images.length && !videos.length && <div className="unanswered">No reply.</div>}
      {failure && <div className="failure" role="alert">{failure}</div>}
      <Sources sections={sections} onShow={setSource} />
      {!draft && <div className={`tools ${last ? 'always' : ''}`}>
        <Versions chatKey={chatKey} id={message.id} versions={versions} busy={busy} />
        <CopyButton text={plainText(message)} />
        <button className="icon small" aria-label="Try again" title="Try again" disabled={busy || !message.parentId} onClick={() => answer(chatKey, message.parentId!)}><RefreshCw size={15} /></button>
        <SentAt timestamp={message.timestamp} />
      </div>}
      {source && <Dialog title={labelOf(source)} onClose={() => setSource(null)} className="source">
        {source.address && <button className="link" onClick={() => window.app.openExternal(source.address!)}>{source.address} <ExternalLink size={13} /></button>}
        {source.excerpts.map((text, i) => <blockquote key={i}>{text}</blockquote>)}
      </Dialog>}
    </article>
  )
}

/** What the model did between two pieces of text. More than one step is folded into a line that opens. */
function Steps({ steps, live }: { steps: Step[]; live: boolean }) {
  const [open, setOpen] = useState(false)
  const [opened, setOpened] = useState<number[]>([])
  const several = steps.length > 1
  const toggle = (i: number): void => {
    setOpened(opened.includes(i) ? opened.filter((n) => n !== i) : [...opened, i])
    // Someone reading the first step keeps seeing it when a second one turns this into a folded line.
    if (!several) setOpen(!opened.includes(i))
  }
  const list = steps.map((step, i) => <StepView key={i} step={step} live={live} open={opened.includes(i)} onToggle={() => toggle(i)} />)
  if (!several) return list
  const current = live ? steps.filter((step) => !step.done && !(step.kind === 'tool' && step.failed)).at(-1) : undefined
  return (
    <div className="step">
      <button aria-expanded={open} onClick={() => setOpen(!open)} className={current ? 'live' : ''}>
        {current ? <StepTitle step={current} live /> : <>
          {steps.some((step) => step.kind === 'tool') ? <Wrench size={14} /> : <Brain size={14} />} <span>{stepsSummary(steps)}</span>
        </>} <ChevronRight size={14} className={open ? 'turned' : ''} />
      </button>
      {open && <div>{list}</div>}
    </div>
  )
}

function StepTitle({ step, live }: { step: Step; live: boolean }) {
  if (step.kind === 'reasoning') return <><Brain size={14} /> <span>{live && !step.done ? 'Thinking…' : thoughtFor(step.seconds)}</span></>
  const { name, done, failed } = step
  if (name === 'ask_user') return <><MessageCircleQuestion size={14} /> <span>{done && !failed ? 'Asked you' : 'Question for you'}</span></>
  return <><Wrench size={14} /> <span>{failed ? "Couldn't use" : done ? 'Used' : 'Using'} {toolName(name)}{done || failed ? '' : '…'}</span></>
}

function StepView({ step, live, open, onToggle }: { step: Step; live: boolean; open: boolean; onToggle: () => void }) {
  const title = <StepTitle step={step} live={live} />
  if (step.kind === 'tool' && (step.name === 'ask_user' || (!step.input && !step.result))) return <div className="step"><div className="plain">{title}</div></div>
  return (
    <div className="step">
      <button aria-expanded={open} onClick={onToggle} className={step.kind === 'reasoning' && live && !step.done ? 'live' : ''}>
        {title} <ChevronRight size={14} className={open ? 'turned' : ''} />
      </button>
      {open && (step.kind === 'reasoning' ? <div><Markdown text={step.text} /></div> : <div>
        {step.input && <pre aria-label="Given to the tool">{step.input}</pre>}
        {step.result && <pre aria-label="What the tool returned">{step.result.length > 5000 ? `${step.result.slice(0, 5000)}…` : step.result}</pre>}
      </div>)}
    </div>
  )
}

/** Local models can take a while to load, and so can making a long chat fit. Say so, or it looks stuck. */
function Waiting({ startedAt, started, compacting }: { startedAt: number; started: boolean; compacting: boolean }) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setElapsed(Math.round((Date.now() - startedAt) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [startedAt])
  return <div className="waiting-reply"><span className="pulse" />
    {compacting ? 'Compacting context…' : !started && elapsed >= 8 && `Waiting for the model to start, ${elapsed} s`}
  </div>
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
      <button className="thumb" aria-label={`View ${file.name ?? 'image'}`} onClick={() => setZoomed(true)}><img src={source} alt={file.name ?? 'Attached image'} data-name={file.name ?? ''} /></button>
      {zoomed && <Dialog title={file.name ?? 'Image'} onClose={() => setZoomed(false)} className="image">
        <img src={source} alt="" data-name={file.name ?? ''} />
        {isPhone && <button className="button" onClick={() => window.app.pointAtImage(source, file.name ?? '')}><Share size={18} /> Share</button>}
      </Dialog>}
    </>
  }
  return <span className="file"><FileText size={16} /> {file.name ?? (image ? 'Image' : 'File')}</span>
}
