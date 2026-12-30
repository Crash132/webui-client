import { Check, ChevronDown, RotateCw } from 'lucide-react'
import { useState } from 'react'
import { chooseModel, currentChat, loadModels, updateSettings, useStore } from '../lib/store'
import { Popup } from './ui'

export function ModelPicker() {
  const models = useStore((s) => s.models)
  const error = useStore((s) => s.modelsError)
  const selected = useStore((s) => currentChat(s).model)
  const preferred = useStore((s) => s.app?.settings.defaultModel)
  const [query, setQuery] = useState('')
  const model = models.find((m) => m.id === selected)
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = models.filter((m) => words.every((w) => `${m.name} ${m.id}`.toLowerCase().includes(w)))

  return (
    <Popup label="Choose a model" className="model-picker" panelClass="models" opensOn="models:open"
      button={<><span>{model?.name ?? (selected || (error ? 'Models unavailable' : 'No models'))}</span><ChevronDown size={15} /></>}>
      {(close) => <>
        {models.length > 6 && <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a model" aria-label="Find a model" spellCheck={false}
          onKeyDown={(e) => { if (e.key === 'Enter' && shown[0]) { chooseModel(shown[0].id); setQuery(''); close() } }} />}
        <div className="options">
          {selected && !model && models.length > 0 && <p className="hint">{selected} isn't available any more. Pick another model to keep going.</p>}
          {error && <p className="hint">{error}</p>}
          {!error && !models.length && <p className="hint">This account can't use any models yet. An administrator can grant access on the server.</p>}
          {shown.map((m) => (
            <button key={m.id} aria-pressed={m.id === selected} title={m.id} onClick={() => { chooseModel(m.id); setQuery(''); close() }}>
              <span><b>{m.name}</b>{m.description && <small>{m.description}</small>}</span>
              {m.id === selected && <Check size={16} />}
            </button>
          ))}
          {!shown.length && models.length > 0 && <p className="hint">Nothing matches "{query}".</p>}
        </div>
        <div className="panel-foot">
          <button disabled={!model || preferred === selected} onClick={() => updateSettings({ defaultModel: selected })}>
            {preferred === selected && model ? 'Default for new chats' : 'Use for new chats'}
          </button>
          <button aria-label="Reload models" title="Reload models" onClick={() => loadModels()}><RotateCw size={14} /></button>
        </div>
      </>}
    </Popup>
  )
}
