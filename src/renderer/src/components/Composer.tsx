import { ArrowUp, FileText, Globe, Image, KeyRound, LoaderCircle, Paperclip, Square, SquareDashedMousePointer, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Attachment } from '../../../shared/chat'
import { signInsFor } from '../../../shared/extras'
import { keepHere, readImage, uploadDocument, uploadImage } from '../lib/files'
import { isPhone, offerCursor } from '../lib/platform'
import { currentChat, getState, imageData, imagesFor, imagesOn, modelOf, notNow, seesPictures, sendUnsent, setImages, setUnsent, setWebSearch, signInToTool, stop, toast, unsentIn, uploadsPictures, usable as canAnswer, useStore, webSearchFor, withoutTools } from '../lib/store'
import { leaveText } from '../lib/touch'
import { ModelControls } from './ModelControls'

export function Composer({ chatKey }: { chatKey: string }) {
  const { text, files, sending } = useStore((s) => unsentIn(chatKey, s))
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
  // A phone makes its own pictures of the screen, and its apps can't.
  const canCapture = useStore((s) => !isPhone && seesPictures(currentChat(s), s))
  const withEnter = useStore((s) => s.app?.settings.sendWithEnter ?? true)
  const [capturing, setCapturing] = useState(false)

  useLayoutEffect(() => {
    const el = box.current!
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px` // The style sheet has the limit.
  }, [text])
  useEffect(() => {
    offerCursor(box.current)
    const use = (e: Event): void => { setUnsent(chatKey, { text: (e as CustomEvent<string>).detail }); box.current?.focus() }
    const focus = (): void => offerCursor(box.current)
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
      setUnsent(chatKey, ({ files }) => ({ files: [...files, { key, name: file.name || 'Pasted image', image, ready: null }] }))
      const wanted = (): boolean => unsentIn(chatKey, getState()).files.some((f) => f.key === key)
      ;(!image ? uploadDocument(file, wanted) : uploadsPictures(chat, getState()) ? uploadImage(file, !!chat.code) : readImage(file)).then(
        (ready) => setUnsent(chatKey, ({ files }) => ({ files: files.map((f) => (f.key === key ? { ...f, ready } : f)) })),
        (e) => {
          if (!wanted()) return
          setUnsent(chatKey, ({ files }) => ({ files: files.filter((f) => f.key !== key) }))
          toast(`Couldn't attach ${file.name}. ${e instanceof Error ? e.message : ''}`)
        }
      )
    }
  }

  async function capture(): Promise<void> {
    setCapturing(true)
    const reply = await window.app.captureScreen()
    setCapturing(false)
    if (!reply.ok) return toast(reply.message)
    // By now the chat may be gone, as after signing out.
    if (!reply.data || !getState().open[chatKey]) return
    const ready = keepHere(`Screenshot ${new Date().toLocaleString('sv').replace(/:/g, '.')}.png`, reply.data)
    setUnsent(chatKey, ({ files }) => ({ files: [...files, { key: crypto.randomUUID(), name: ready.name!, image: true, ready }] }))
    box.current?.focus()
  }

  const uploading = files.find((f) => !f.ready)
  // The server can take long to read a document, or never finish, so say what the message is waiting for.
  const waiting = uploading && `${uploading.name} isn't ready yet. Remove it to send without it.`
  const ready = !streaming && !sending && !loading && usable && !uploading && (!!text.trim() || files.length > 0)
  function submit(): void {
    if (!ready) {
      if (waiting && !streaming) toast(waiting)
      return
    }
    if (isPhone) leaveText() // Makes room for the reply.
    void sendUnsent(chatKey)
  }

  return (
    <div className={`composer ${dragging ? 'dragging' : ''}`} onMouseDown={(e) => {
      const beside = e.target === e.currentTarget
      // On a phone, its buttons leave the keyboard as it is.
      if (beside || (isPhone && !(e.target as Element).closest('textarea, input'))) e.preventDefault()
      if (beside) box.current?.focus()
    }}>
      <ToolSignIns />
      {files.length > 0 && <div className="attachments">
        {files.map((f) => (
          <span key={f.key} className={`file ${f.image && f.ready ? 'picture' : ''}`}>
            {!f.ready ? <LoaderCircle className="spin" size={16} /> : f.image ? <Picture file={f.ready} /> : <FileText size={16} />}
            {!(f.image && f.ready) && <span>{f.name}</span>}
            <button className="icon small" aria-label={`Remove ${f.name}`} disabled={sending} onClick={() => setUnsent(chatKey, { files: files.filter((other) => other.key !== f.key) })}><X size={13} /></button>
          </span>
        ))}
      </div>}
      <textarea ref={box} rows={1} value={text} readOnly={sending} enterKeyHint={withEnter ? 'send' : 'enter'} onChange={(e) => setUnsent(chatKey, { text: e.target.value })} aria-label="Message"
        placeholder={dragging ? 'Drop files to attach them' : code ? 'Describe a task' : modelName ? `Message ${modelName}` : 'Write a message'}
        onPaste={(e) => {
          const pasted = [...e.clipboardData.files]
          if (pasted.length) { e.preventDefault(); attach(pasted) }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && streaming && !stopping) {
            e.preventDefault() // It would put the small window away as well.
            void stop(chatKey)
          }
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          if (withEnter ? !e.shiftKey : e.ctrlKey || e.metaKey) { e.preventDefault(); submit() }
        }} />
      <div className="composer-bar">
        <input ref={picker} type="file" multiple hidden onChange={(e) => { attach([...(e.target.files ?? [])]); e.target.value = '' }} />
        <button className="icon" aria-label="Attach files" title="Attach files" onClick={() => picker.current?.click()}><Paperclip size={18} /></button>
        {canCapture && <button className="icon" aria-label="Capture the screen" title="Capture a part of the screen" disabled={capturing} onClick={capture}><SquareDashedMousePointer size={18} /></button>}
        {asksToSearch && <button className="toggle" aria-pressed={webSearch} onClick={() => setWebSearch(!webSearch)} title="Search the web for each message"><Globe size={16} /> Search web</button>}
        {asksForImages && <button className="toggle" aria-pressed={images} onClick={() => setImages(!images)} title="Make an image for each message in this chat"><Image size={16} /> Image</button>}
        <ModelControls />
        <span className="grow" />
        {streaming
          ? <button className="send" aria-label="Stop" title="Stop (Esc)" disabled={stopping} onClick={() => stop(chatKey)}><Square size={14} fill="currentColor" /></button>
          : <button className="send" aria-label="Send" title={waiting || 'Send'} disabled={!ready} onClick={submit}>{sending ? <LoaderCircle className="spin" size={18} /> : <ArrowUp size={19} />}</button>}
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
