import { ArrowUp, FileText, Globe, Image, KeyRound, LoaderCircle, Paperclip, Square, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Attachment } from '../../../shared/chat'
import { signInsFor } from '../../../shared/extras'
import { readImage, uploadDocument, uploadImage } from '../lib/files'
import { currentChat, getState, imageData, imagesFor, imagesOn, modelOf, notNow, send, setImages, setWebSearch, signInToTool, stop, toast, uploadsPictures, usable as canAnswer, useStore, webSearchFor, withoutTools } from '../lib/store'
import { ModelControls } from './ModelControls'

interface Pending { key: string; name: string; image: boolean; ready: Attachment | null }

/** What was being typed in each chat, so switching away and back doesn't lose it. */
const drafts = new Map<string, { text: string; files: Pending[] }>()

export function Composer({ chatKey }: { chatKey: string }) {
  const [text, setText] = useState(() => drafts.get(chatKey)?.text ?? '')
  const [files, setFiles] = useState<Pending[]>(() => drafts.get(chatKey)?.files ?? [])
  const streaming = useStore((s) => !!s.open[chatKey]?.streaming)
  const stopping = useStore((s) => !!s.open[chatKey]?.streaming?.stopping)
  const loading = useStore((s) => !!s.open[chatKey]?.loading)
  const usable = useStore((s) => canAnswer(currentChat(s), s))
  const modelName = useStore((s) => modelOf(currentChat(s), s)?.name)
  const code = useStore((s) => !!s.open[chatKey]?.code)
  // Where the model can decide for itself when to search or make an image, there is nothing to switch on.
  const asksToSearch = useStore((s) => webSearchFor(currentChat(s), s) === 'ask')
  const webSearch = useStore((s) => s.webSearch)
  const asksForImages = useStore((s) => imagesFor(currentChat(s), s) === 'ask')
  const images = useStore((s) => imagesOn(currentChat(s), s))
  const box = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)

  useEffect(() => { drafts.set(chatKey, { text, files }) }, [text, files])
  useLayoutEffect(() => {
    const el = box.current!
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, innerHeight * 0.4)}px`
  }, [text])
  useEffect(() => {
    box.current?.focus()
    const use = (e: Event): void => { setText((e as CustomEvent<string>).detail); box.current?.focus() }
    const focus = (): void => box.current?.focus()
    addEventListener('composer:use', use)
    addEventListener('composer:focus', focus)
    return () => { removeEventListener('composer:use', use); removeEventListener('composer:focus', focus) }
  }, [])

  // Files can be dropped anywhere in the window.
  useEffect(() => {
    const over = (e: DragEvent): void => {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      setDragging(true)
    }
    const leave = (e: DragEvent): void => { if (!e.relatedTarget) setDragging(false) }
    const drop = (e: DragEvent): void => { e.preventDefault(); setDragging(false); attach([...(e.dataTransfer?.files ?? [])]) }
    addEventListener('dragover', over)
    addEventListener('dragleave', leave)
    addEventListener('drop', drop)
    return () => { removeEventListener('dragover', over); removeEventListener('dragleave', leave); removeEventListener('drop', drop) }
  }, [])

  function attach(list: File[]): void {
    for (const file of list) {
      const image = file.type.startsWith('image/') && file.type !== 'image/svg+xml'
      const key = crypto.randomUUID()
      const chat = getState().open[chatKey]!
      setFiles((now) => [...now, { key, name: file.name || 'Pasted image', image, ready: null }])
      ;(!image ? uploadDocument(file) : uploadsPictures(chat, getState()) ? uploadImage(file, !!chat.code) : readImage(file)).then(
        (ready) => setFiles((now) => now.map((f) => (f.key === key ? { ...f, ready } : f))),
        (e) => {
          setFiles((now) => now.filter((f) => f.key !== key))
          toast(`Couldn't attach ${file.name}. ${e instanceof Error ? e.message : ''}`)
        }
      )
    }
  }

  const uploading = files.some((f) => !f.ready)
  const ready = !streaming && !loading && usable && !uploading && (!!text.trim() || files.length > 0)
  function submit(): void {
    if (!ready) return
    const attachments = files.map((f) => f.ready!)
    setText('')
    setFiles([])
    drafts.delete(chatKey)
    void send(chatKey, text.trim(), attachments)
  }

  return (
    <div className={`composer ${dragging ? 'dragging' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); box.current?.focus() } }}>
      <ToolSignIns />
      {files.length > 0 && <div className="attachments">
        {files.map((f) => (
          <span key={f.key} className={`file ${f.image && f.ready ? 'picture' : ''}`}>
            {!f.ready ? <LoaderCircle className="spin" size={16} /> : f.image ? <Picture file={f.ready} /> : <FileText size={16} />}
            {!(f.image && f.ready) && <span>{f.name}</span>}
            <button className="icon small" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((other) => other.key !== f.key))}><X size={13} /></button>
          </span>
        ))}
      </div>}
      <textarea ref={box} rows={1} value={text} onChange={(e) => setText(e.target.value)} aria-label="Message"
        placeholder={dragging ? 'Drop files to attach them' : code ? 'Describe a task' : modelName ? `Message ${modelName}` : 'Write a message'}
        onPaste={(e) => {
          const pasted = [...e.clipboardData.files]
          if (pasted.length) { e.preventDefault(); attach(pasted) }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && streaming && !stopping) void stop(chatKey)
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          const withEnter = getState().app?.settings.sendWithEnter ?? true
          if (withEnter ? !e.shiftKey : e.ctrlKey || e.metaKey) { e.preventDefault(); submit() }
        }} />
      <div className="composer-bar">
        <input ref={picker} type="file" multiple hidden onChange={(e) => { attach([...(e.target.files ?? [])]); e.target.value = '' }} />
        <button className="icon" aria-label="Attach files" title="Attach files" onClick={() => picker.current?.click()}><Paperclip size={18} /></button>
        {asksToSearch && <button className="toggle" aria-pressed={webSearch} onClick={() => setWebSearch(!webSearch)} title="Search the web for each message"><Globe size={16} /> Search web</button>}
        {asksForImages && <button className="toggle" aria-pressed={images} onClick={() => setImages(!images)} title="Make an image for each message in this chat"><Image size={16} /> Image</button>}
        <ModelControls />
        <span className="grow" />
        {streaming
          ? <button className="send" aria-label="Stop" title="Stop (Esc)" disabled={stopping} onClick={() => stop(chatKey)}><Square size={14} fill="currentColor" /></button>
          : <button className="send" aria-label="Send" title="Send" disabled={!ready} onClick={submit}><ArrowUp size={19} /></button>}
      </div>
    </div>
  )
}

function Picture({ file }: { file: Attachment }) {
  const [source, setSource] = useState<string | null>(null)
  useEffect(() => { void imageData(file).then(setSource) }, [file])
  return source ? <img src={source} alt="" /> : <span className="blank" />
}

/** Tools that the model could use, if only the person signed in to them. Messages go without them until then. */
function ToolSignIns() {
  const config = useStore((s) => s.app?.server?.config)
  const model = useStore((s) => (withoutTools(currentChat(s), s) ? undefined : modelOf(currentChat(s), s)))
  const tools = useStore((s) => s.tools)
  const web = useStore((s) => s.web)
  const later = useStore((s) => s.notNow)
  const missing = model ? signInsFor(config, model.info, tools, web).filter((tool) => !later.includes(tool.id)) : []
  if (!missing.length) return null
  return (
    <ul className="tool-sign-ins" aria-label="Tools that need you to sign in" role="status">
      {missing.map((tool) => (
        <li key={tool.id}>
          <KeyRound size={16} />
          <span>{model!.name} can't use <b>{tool.name ?? tool.id}</b> until you sign in to it.</span>
          <button className="button" aria-label={`Sign in to ${tool.name ?? tool.id}`} onClick={() => signInToTool(tool)}>Sign in</button>
          <button className="icon small" aria-label={`Not now: ${tool.name ?? tool.id}`} title="Not now" onClick={() => notNow(tool.id)}><X size={13} /></button>
        </li>
      ))}
    </ul>
  )
}
