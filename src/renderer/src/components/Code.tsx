import { useState } from 'react'
import { chooseMachine, codeStatus, loadCode, useStore, type OpenChat } from '../lib/store'

/** Where a new chat in Code will work. With several machines, it is also where one of them is chosen. */
export function CodeGreeting({ chat }: { chat: OpenChat }) {
  const all = useStore((s) => s)
  const status = codeStatus(chat, all)
  const [changing, setChanging] = useState(false)
  const machines = all.machines ?? []
  const machine = machines.find(({ id }) => id === chat.code!.machine)
  if (status.kind === 'choose' || changing) {
    return (
      <div className="ask" role="group" aria-label="Choose a machine">
        <b>Which machine should Code use?</b>
        {status.kind === 'choose' && status.gone && <p>The one you chose isn't available any more.</p>}
        <div className="actions">
          {machines.map(({ id, name }) => (
            <button key={id} className="button" aria-pressed={id === machine?.id} onClick={() => { setChanging(false); void chooseMachine(id) }}>{name || id}</button>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className="greeting">
      <h1>Code</h1>
      {machine && <p>
        Works in {chat.code!.directory} on {machine.name || 'your machine'}.
        {machines.length > 1 && <> <button className="link" onClick={() => setChanging(true)}>Change machine</button></>}
      </p>}
    </div>
  )
}

/** Why a chat in Code can't go on, if it can't. */
export function CodeNotice({ chat }: { chat: OpenChat }) {
  const status = codeStatus(chat, useStore((s) => s))
  if (chat.loading || chat.loadError) return null
  if (status.kind === 'loading') return <p className="fine" role="status">Connecting to the machine…</p>
  if (status.kind !== 'problem') return null
  return (
    <div className="banner" role="alert">
      {status.text} <button className="link" onClick={() => loadCode()}>Try again</button>
      {status.models && <> or <button className="link" onClick={(e) => { e.stopPropagation(); dispatchEvent(new Event('models:open')) }}>pick another model</button></>}
    </div>
  )
}
