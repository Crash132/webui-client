import { Check, ShieldAlert } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { ArtifactTool, Never, Site } from '../../../shared/artifacts'
import { thisDevice } from '../lib/platform'
import { chooseSites, forgetTools, toolsAllowed, useStore } from '../lib/store'
import { Dialog } from './ui'

/**
 * What an artifact may reach. The app draws all of this outside the artifact, which can neither fake nor answer it.
 */

const WHY: Record<Never, string> = {
  network: `It is on ${thisDevice} or your own network.`, plain: "The connection wouldn't be encrypted.", server: 'It is your Open WebUI server.',
  tools: "Artifacts with tools can't connect to other sites.", proxy: `A proxy is in use on ${thisDevice}, so Yavlo can't check where it leads.`,
  odd: "It isn't a normal address."
}

/**
 * Whether enough time has passed since something came up for a click to be meant for it. The artifact picks that
 * moment, which could be right when someone is about to click there. `again` starts over.
 */
export function useSettled(what: string): [boolean, () => void] {
  const [settled, setSettled] = useState<string | null>(null)
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    const timer = setTimeout(setSettled, 700, what)
    return () => clearTimeout(timer)
  }, [what, turn])
  return [settled === what, useCallback(() => setTurn((n) => n + 1), [])]
}

const Names = ({ sites, why = false }: { sites: Site[]; why?: boolean }) => (
  <ul>{sites.map(({ name, never }) => <li key={name}><b>{name}</b>{why && never && <small> {WHY[never]}</small>}</li>)}</ul>
)

/** Above an artifact that wants to connect to sites nobody has decided about yet. */
export function SiteBar({ sites }: { sites: Site[] }) {
  const open = sites.filter((site) => !site.choice)
  const asks = open.filter((site) => !site.never)
  // Nothing to decide about these, so they come after the others.
  const shown = asks.length ? asks : open
  const [settled, again] = useSettled(shown.map((site) => site.name).join(' '))
  if (!shown.length) return null
  const choose = (these: Site[], choice: 'allowed' | 'blocked'): void => void chooseSites(these.map((site) => site.name), choice)
  return (
    // Clicking fast on something in the artifact mustn't end up on a button that has just come up in its place.
    <section className="site-bar" aria-label="Connections of this artifact" onPointerDown={() => { if (!settled) again() }}>
      <ShieldAlert size={18} />
      <div role="status">
        {asks.length ? <>
          <p>This artifact wants to connect to {asks.length === 1 ? <b>{asks[0]!.name}</b> : `${asks.length} sites:`}</p>
          {asks.length > 1 && <Names sites={asks} />}
          <p className="fine">{asks.length === 1 ? 'If you allow it, this site' : 'If you allow them, each of these sites'} can receive whatever is in the page, including what you type or save in it.</p>
        </> : <>
          <p>Yavlo stopped this artifact from connecting to:</p>
          <Names sites={shown} why />
        </>}
      </div>
      <div className="actions">
        {asks.length ? <>
          <button className="button" disabled={!settled} onClick={() => choose(open, 'blocked')}>Keep blocked</button>
          <button className="button" disabled={!settled} onClick={() => choose(asks, 'allowed')}>Allow</button>
        </> : <button className="button" disabled={!settled} onClick={() => choose(shown, 'blocked')}>OK</button>}
      </div>
    </section>
  )
}

/** Everything that was allowed or turned down, to take back. */
export function AccessDialog({ title, sites, tools, onClose }: { title: string; sites: Site[]; tools: ArtifactTool[]; onClose: () => void }) {
  const [allowed, setAllowed] = useState<string[] | null>(tools.length ? null : [])
  const [problem, setProblem] = useState('')
  const loading = useStore((s) => s.artifact?.loading)
  const failed = (e: unknown): void => setProblem(e instanceof Error ? e.message : String(e))
  useEffect(() => { if (tools.length && !loading) void toolsAllowed().then(setAllowed, failed) }, [tools, loading])
  const takeBack = (name: string): void => void chooseSites([name], null).catch(failed)
  return (
    <Dialog title="Permissions" onClose={onClose} className="access">
      <p>What "{title}" may reach.</p>
      <section>
        <h3>Sites</h3>
        {sites.length ? <ul>{sites.map((site) => (
          <li key={site.name}>
            <span><b>{site.name}</b><small>{site.never ? `Never allowed. ${WHY[site.never]}` : site.choice === 'allowed' ? 'Allowed' : site.choice ? 'Blocked' : 'Blocked until you decide'}</small></span>
            {site.choice && !site.never && <button className="button" aria-label={`Take back the choice about ${site.name}`} onClick={() => takeBack(site.name)}>Take back</button>}
          </li>
        ))}</ul> : <p>It hasn't tried to connect to any. It can only load its own files.</p>}
        {sites.some((site) => site.choice) && <p className="fine">These choices are for this version of the artifact. If it changes, it has to ask again.</p>}
      </section>
      {tools.length > 0 && <section>
        <h3>Tools</h3>
        <ul>{tools.map((tool) => (
          <li key={tool.name}><span><b>{tool.name}</b><small>{tool.read_only ? 'Reads only' : 'Asks every time'}</small></span>{allowed?.includes(tool.name) && <small className="on"><Check size={14} /> Allowed</small>}</li>
        ))}</ul>
        {allowed && (allowed.length ? <>
          <button className="button" onClick={() => void forgetTools().then(() => setAllowed([])).catch(failed)}>Take back all tools</button>
          <p className="fine">That counts for the web page too.</p>
        </> : <p>You haven't allowed any. It has to ask you first.</p>)}
      </section>}
      {problem && <p className="error" role="alert">{problem}</p>}
    </Dialog>
  )
}
