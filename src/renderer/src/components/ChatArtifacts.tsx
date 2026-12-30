import { AppWindow } from 'lucide-react'
import { useMemo } from 'react'
import { artifactsAfter, type MadeArtifact } from '../../../shared/artifacts'
import { thread } from '../../../shared/chat'
import { currentChat, openArtifact, toggleArtifacts, useStore } from '../lib/store'

/** The artifacts that the replies in this chat made, changed or opened, the latest first. */
export function useChatArtifacts(): MadeArtifact[] {
  const history = useStore((s) => currentChat(s).history)
  const draft = useStore((s) => currentChat(s).streaming?.draft.output)
  const saved = useMemo(() => artifactsAfter(thread(history).map((message) => message.output)), [history])
  return useMemo(() => (draft ? artifactsAfter([draft], saved) : saved).toReversed(), [saved, draft])
}

/** At the top of a chat that has any. */
export function ArtifactsButton() {
  const made = useChatArtifacts()
  const open = useStore((s) => !!s.artifact || s.artifactList)
  if (!made.length) return null
  const label = made.length === 1 ? 'Artifact in this chat' : `${made.length} artifacts in this chat`
  return (
    <button className="icon counted" aria-label={label} title={open ? 'Close the artifact panel' : label} aria-pressed={open} onClick={() => toggleArtifacts(made)}>
      <AppWindow size={18} />{made.length > 1 && <span>{made.length}</span>}
    </button>
  )
}

/** In the panel, to choose from. */
export function ChatArtifacts() {
  const made = useChatArtifacts()
  return (
    <div className="artifact-list">
      {made.map(({ id, title }) => <button key={id} className="artifact-card" onClick={() => openArtifact(id, title)}>
        <AppWindow size={20} /> <span><b>{title}</b><small>Open artifact</small></span>
      </button>)}
      {!made.length && <p className="hint">This chat has no artifacts any more.</p>}
    </div>
  )
}
