import { useState, type ReactNode } from 'react'
import { systemPrompt } from '../../../shared/preferences'
import { APP_NAME, type Settings } from '../../../shared/types'
import { isMac, isPhone, systemName } from '../lib/platform'
import { signOut, updateSettings, useStore } from '../lib/store'
import { Dialog } from './ui'
import { UpdateControl, updateHint } from './Updates'

// Option+Space types a non-breaking space on a Mac.
const KEYS: Record<string, string> = { ' ': 'Space', '\u00a0': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', '+': 'Plus' }

const tray = isMac ? 'Show in the menu bar' : 'Keep running in the tray when closed'
const login = isMac ? 'Open at login' : 'Open when I sign in to Windows'
const enter = isPhone ? 'Send with the return key' : 'Send with Enter'

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const app = useStore((s) => s.app)!
  const models = useStore((s) => s.models)
  const web = useStore((s) => s.web)
  const webPrompt = systemPrompt(null, '', web)
  const webTemperature = web?.params?.temperature
  const { settings, server, user, updates } = app
  const [error, setError] = useState('')
  const change = async (patch: Partial<Settings>): Promise<void> => setError((await updateSettings(patch)) ?? '')
  const problem = error && <p className="error" role="alert">{error}</p>

  return (
    <Dialog title="Settings" onClose={onClose} className="settings">
      <section>
        <h3>Appearance</h3>
        <Row label="Theme">
          <Choice label="Theme" value={settings.theme} options={{ system: `Match ${systemName}`, light: 'Light', dark: 'Dark' }} onChange={(theme) => change({ theme })} />
        </Row>
        <Row label="Text size">
          <Choice label="Text size" value={settings.textSize} options={{ small: 'Small', medium: 'Medium', large: 'Large' }} onChange={(textSize) => change({ textSize })} />
        </Row>
      </section>
      <section>
        <h3>Chat</h3>
        <Row label="Model for new chats">
          <select aria-label="Model for new chats" value={settings.defaultModel} onChange={(e) => change({ defaultModel: e.target.value })}>
            <option value="">Server's default</option>
            {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </Row>
        <label className="stacked">Instructions for every chat
          <textarea rows={4} defaultValue={settings.instructions} placeholder={webPrompt ? `From your web settings: ${webPrompt}` : 'For example: keep answers short, and use metric units.'}
            onBlur={(e) => { if (e.target.value !== settings.instructions) void change({ instructions: e.target.value }) }} />
          {webPrompt && <small>{settings.instructions.trim() ? 'Used instead of the system prompt in your web settings.' : 'The system prompt in your web settings is used unless you write something here.'}</small>}
        </label>
        <Row label="Temperature" hint="Higher is more varied, lower is more predictable.">
          <Check checked={settings.temperature !== null} onChange={(on) => change({ temperature: on ? 0.8 : null })} label="Set temperature myself" text={settings.temperature !== null ? '' : webTemperature == null ? "Model's own" : `${webTemperature}, from your web settings`} />
          {settings.temperature !== null && <>
            <input type="range" min={0} max={2} step={0.1} value={settings.temperature} aria-label="Temperature" onChange={(e) => change({ temperature: Number(e.target.value) })} />
            <output>{settings.temperature.toFixed(1)}</output>
          </>}
        </Row>
        <Row label={enter} hint={isPhone ? 'Otherwise it starts a new line.' : settings.sendWithEnter ? 'Shift+Enter starts a new line.' : `${isMac ? '⌘' : 'Ctrl+'}Enter sends.`}>
          <Check checked={settings.sendWithEnter} onChange={(sendWithEnter) => change({ sendWithEnter })} label={enter} />
        </Row>
        <Row label="Notify me when a reply is ready" hint={isPhone ? 'Only while you use another app.' : 'Only when the window is in the background.'}>
          <Check checked={settings.notifyWhenDone} onChange={(notifyWhenDone) => change({ notifyWhenDone })} label="Notify me when a reply is ready" />
        </Row>
        {isPhone && problem}
      </section>
      {!isPhone && <section>
        <h3>{systemName}</h3>
        <Row label={tray}>
          <Check checked={settings.closeToTray} onChange={(closeToTray) => change({ closeToTray })} label={tray} />
        </Row>
        <Row label={login} hint={isMac ? 'Starts without opening the window.' : undefined}>
          <Check checked={settings.openAtLogin} onChange={(openAtLogin) => change({ openAtLogin })} label={login} />
        </Row>
        <Row label="Shortcut to show the window" hint="Works from any app while this one is running.">
          <Hotkey value={settings.hotkey} onChange={(hotkey) => change({ hotkey })} />
        </Row>
        <Row label="Shortcut for a quick question" hint="Opens a small window on top of any app. It works as long as this one is running.">
          <Hotkey value={settings.quickHotkey} onChange={(quickHotkey) => change({ quickHotkey })} />
        </Row>
        {problem}
      </section>}
      <section>
        <h3>Account</h3>
        <Row label={user?.name ?? ''} hint={user?.email}><button className="button" onClick={() => { onClose(); void signOut() }}>Sign out</button></Row>
        <Row label={server?.config.name ?? 'Server'} hint={`${server?.url} · Open WebUI ${server?.config.version}`}>
          <button className="button" onClick={() => window.app.openExternal(server!.url)}>Open web page</button>
        </Row>
      </section>
      {isPhone ? <p className="fine">Version {app.version}</p> : <section>
        <h3>Updates</h3>
        {updates.state !== 'unsupported' && <Row label="Update automatically" hint="Downloads new versions and installs them when you close the app.">
          <Check checked={settings.autoUpdate} onChange={(autoUpdate) => change({ autoUpdate })} label="Update automatically" />
        </Row>}
        <Row label={`Version ${app.version}`} hint={updateHint(updates)}><UpdateControl status={updates} /></Row>
      </section>}
      <p className="fine">{APP_NAME} is an independent app and is not affiliated with Open WebUI.</p>
    </Dialog>
  )
}

const Row = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
  <div className="row"><div><span>{label}</span>{hint && <small>{hint}</small>}</div><div className="control">{children}</div></div>
)

const Check = ({ checked, onChange, label, text }: { checked: boolean; onChange: (on: boolean) => void; label: string; text?: string }) => (
  <label className="switch">{text}<input type="checkbox" role="switch" checked={checked} aria-label={label} onChange={(e) => onChange(e.target.checked)} /></label>
)

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Record<T, string>; onChange: (value: T) => void }) {
  return (
    <div className="choice" role="group" aria-label={label}>
      {(Object.keys(options) as T[]).map((key) => <button key={key} aria-pressed={key === value} onClick={() => onChange(key)}>{options[key]}</button>)}
    </div>
  )
}

function Hotkey({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [recording, setRecording] = useState(false)
  return <>
    <button className="button" aria-pressed={recording} onClick={() => setRecording(true)} onBlur={() => setRecording(false)}
      onKeyDown={(e) => {
        if (!recording) return
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Escape') return setRecording(false)
        if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return
        // Without a modifier it would swallow an ordinary key in every other app.
        if (!e.ctrlKey && !e.altKey && !(isMac && e.metaKey)) return
        const key = KEYS[e.key] ?? (e.code.startsWith('Key') ? e.code.slice(3) : e.code.startsWith('Digit') ? e.code.slice(5) : e.key)
        setRecording(false)
        onChange([e.ctrlKey && 'Ctrl', e.altKey && (isMac ? 'Option' : 'Alt'), e.shiftKey && 'Shift', isMac && e.metaKey && 'Cmd', key].filter(Boolean).join('+'))
      }}>{recording ? `Press keys with ${isMac ? 'Cmd, Option or Ctrl' : 'Ctrl or Alt'}` : value || 'Set shortcut'}</button>
    {value && !recording && <button className="link" onClick={() => onChange('')}>Remove</button>}
  </>
}
