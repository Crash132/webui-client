import { AppWindow, ArrowLeft, Ellipsis, ExternalLink, FileDown, LoaderCircle, Printer, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useState } from 'react'
import { useCovered } from '../lib/covers'
import { isPhone } from '../lib/platform'
import { answerArtifact, artifactAddress, closeArtifact, listArtifacts, printArtifact, refreshArtifact, restyleArtifact, useStore } from '../lib/store'
import type { ArtifactQuestion, OpenArtifact } from '../lib/artifacts'
import { pullBack } from '../lib/touch'
import { AccessDialog, SiteBar, useSettled } from './ArtifactAccess'
import { ChatArtifacts, useChatArtifacts } from './ChatArtifacts'
import { Dialog, Popup } from './ui'

const byFinger = (panel: HTMLElement): (() => void) | undefined => (isPhone ? pullBack(panel, closeArtifact) : undefined)

/** An artifact, or the list of this chat's, beside the chat or, where there is no room for both, `over` it. */
export function ArtifactPanel({ over }: { over: boolean }) {
  const artifact = useStore((s) => s.artifact)
  if (artifact) return <Artifact artifact={artifact} over={over} />
  return (
    <aside ref={byFinger} className="artifact" aria-label="Artifacts in this chat">
      <header className="top drag">
        {over && <BackToChat />}
        <h2>Artifacts in this chat</h2>
        {!isPhone && <button className="icon" aria-label="Close artifacts" title="Close" onClick={closeArtifact}><X size={18} /></button>}
      </header>
      <ChatArtifacts />
    </aside>
  )
}

const BackToChat = () => isPhone ? <button className="icon" aria-label="Back to chat" onClick={closeArtifact}><ArrowLeft size={18} /></button>
  : <button className="button back" onClick={closeArtifact}><ArrowLeft size={16} /> Back to chat</button>

function Artifact({ artifact, over }: { artifact: OpenArtifact; over: boolean }) {
  const [access, setAccess] = useState(false)
  const made = useChatArtifacts()
  const textSize = useStore((s) => s.app?.settings.textSize)
  const { id, title, loading, problem, question, sites, tools } = artifact
  const paper = !loading && !problem
  const openInBrowser = (): void => window.app.openExternal(artifactAddress(id))

  useEffect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)')
    restyleArtifact()
    dark.addEventListener('change', restyleArtifact)
    return () => dark.removeEventListener('change', restyleArtifact)
  }, [textSize])

  return (
    <aside ref={byFinger} className="artifact" aria-label={`Artifact: ${title}`}>
      <header className="top drag">
        {over && <BackToChat />}
        <h2 title={title}>{title}</h2>
        {isPhone ? <Popup label="More about this artifact" className="chat-menu" panelClass="menu" button={<Ellipsis size={18} />}>
          {(close) => <>
            <button disabled={loading} onClick={() => { close(); void refreshArtifact() }}><RefreshCw size={15} /> Refresh</button>
            {!problem && <button onClick={() => { close(); setAccess(true) }}><ShieldCheck size={15} /> Permissions</button>}
            {paper && <PaperButtons close={close} />}
            <button onClick={() => { close(); openInBrowser() }}><ExternalLink size={15} /> Open in browser</button>
          </>}
        </Popup> : <>
          <button className="icon" aria-label="Refresh" title="Refresh" disabled={loading} onClick={() => refreshArtifact()}><RefreshCw size={17} /></button>
          <button className="icon" aria-label="Open in browser" title="Open in browser, where its connections aren't blocked" onClick={openInBrowser}><ExternalLink size={17} /></button>
          {paper && <Popup label="Print or save as PDF" className="print" panelClass="menu" button={<span className="icon" title="Print or save as PDF"><Printer size={17} /></span>}>
            {(close) => <PaperButtons close={close} />}
          </Popup>}
          {!problem && <button className="icon" aria-label="Permissions" title="Permissions" onClick={() => setAccess(true)}><ShieldCheck size={17} /></button>}
          <button className="icon" aria-label="Close artifact" title="Close" onClick={closeArtifact}><X size={18} /></button>
        </>}
      </header>
      {made.length > 1 && made.some((one) => one.id === id) && <button className="all-artifacts" onClick={listArtifacts}><ArrowLeft size={14} /> All {made.length} artifacts in this chat</button>}
      {!problem && !loading && <SiteBar sites={sites} />}
      {problem ? <div className="center" role="alert"><AppWindow size={22} />{problem}</div>
        : loading ? <div className="center"><LoaderCircle className="spin" aria-label="Loading the artifact" /></div>
          : <Page key={id} title={title} />}
      {access && <AccessDialog title={title} sites={sites} tools={tools} onClose={() => setAccess(false)} />}
      {question && <Question key={question.id} title={title} question={question} />}
    </aside>
  )
}

const PaperButtons = ({ close }: { close: () => void }) => <>
  <button onClick={() => { close(); void printArtifact('print') }}><Printer size={15} /> Print…</button>
  <button onClick={() => { close(); void printArtifact('pdf') }}><FileDown size={15} /> Save as PDF…</button>
</>

/** Holds the place in the window where the main process puts the artifact. */
function Page({ title }: { title: string }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const [picture, setPicture] = useState<string | null>(null)
  const covered = useCovered(box)

  useLayoutEffect(() => {
    if (!box || covered) return
    const place = (): void => {
      const { x, y, width, height } = box.getBoundingClientRect()
      window.app.placeArtifact({ x, y, width, height })
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(box)
    addEventListener('resize', place)
    addEventListener('pulled', place)
    return () => { observer.disconnect(); removeEventListener('resize', place); removeEventListener('pulled', place) }
  }, [box, covered])

  useEffect(() => {
    if (!covered) return setPicture(null)
    let stale = false
    // Its picture goes up first, so that it doesn't blink. A page that is too busy to draw one just disappears.
    const drawn = Promise.race([window.app.pictureArtifact(), new Promise<null>((resolve) => setTimeout(resolve, 200, null))])
    void drawn.catch(() => null).then((now) => {
      if (stale) return
      setPicture(now)
      setTimeout(() => { if (!stale) window.app.placeArtifact(null) }, now ? 30 : 0)
    })
    return () => { stale = true }
  }, [covered])
  useEffect(() => () => window.app.placeArtifact(null), [])

  return <div className="artifact-page" ref={setBox}>{picture && <img src={picture} alt={title} />}</div>
}

/** Drawn by the app, over the artifact, so the artifact can neither fake nor answer it. */
function Question({ title, question }: { title: string; question: ArtifactQuestion }) {
  const [ready] = useSettled(question.id)
  const [heading, yes, no] = question.kind === 'tools' ? ['Let this artifact use your tools?', 'Allow', "Don't allow"]
    : question.kind === 'call' ? [`Allow ${question.name}?`, 'Allow', "Don't allow"] : ['Open this link?', 'Open', 'Cancel']
  return (
    <Dialog title={heading} onClose={() => answerArtifact(false)} className="confirm artifact-question">
      {question.kind === 'tools' && <>
        <p>"{title}" will use these as you, with your accounts:</p>
        <ul>{question.tools.map((tool) => <li key={tool.name}><span>{tool.name}</span> <small>{tool.read_only ? 'Reads only' : 'Asks every time'}</small></li>)}</ul>
        <p>{question.owner || 'Its owner'} and anyone else who can edit this artifact can change what it does with the results.</p>
      </>}
      {question.kind === 'call' && <><p>"{title}" wants to use this tool with:</p><pre>{question.input}</pre></>}
      {question.kind === 'link' && <>
        <p>What is in "{title}" could be part of this address. Check it before you open it.</p><pre>{question.url}</pre>
      </>}
      <div className="actions">
        <button className="button" autoFocus onClick={() => answerArtifact(false)}>{no}</button>
        <button className="button primary" disabled={!ready} onClick={() => answerArtifact(true)}>{yes}</button>
      </div>
    </Dialog>
  )
}
