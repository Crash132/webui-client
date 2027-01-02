import { Check, ChevronDown, RotateCw } from 'lucide-react'
import { useState } from 'react'
import { chooseModel, codeModelName, currentChat, loadCode, loadModels, modelsFor, updateSettings, useStore } from '../lib/store'
import { Loading, Popup } from './ui'

export function ModelPicker() {
  const chat = useStore(currentChat)
  const code = !!chat.code
  const models = useStore((s) => modelsFor(chat, s))
  // In Code, the chat itself says what is wrong.
  const error = useStore((s) => (code ? null : s.modelsError))
  const loading = useStore((s) => !code && !s.modelsKnown && !s.modelsError)
  const selected = chat.model
  const preferred = useStore((s) => s.app?.settings.defaultModel)
  const [query, setQuery] = useState('')
  const model = models.find((m) => m.id === selected)
  const name = model?.name ?? (code ? codeModelName(chat) : selected || (models.length ? 'Choose a model' : loading ? 'Loading…' : error ? 'Models unavailable' : 'No models'))
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = models.filter((m) => words.every((w) => `${m.name} ${m.id}`.toLowerCase().includes(w)))

  return (
    <Popup label="Choose a model" name={`Model: ${name}`} className="model-picker" panelClass="models" opensOn="models:open" sheet
      button={<><span>{name}</span><ChevronDown size={15} /></>}>
      {(close) => <>
        {models.length > 6 && <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a model" aria-label="Find a model" spellCheck={false}
          onKeyDown={(e) => { if (e.key === 'Enter' && shown[0]) { chooseModel(shown[0].id); setQuery(''); close() } }} />}
        <div className="options">
          {(selected || code) && !model && models.length > 0 && <p className="hint">{code ? codeModelName(chat) : selected} isn't available any more. Pick another model to keep going.</p>}
          {error && <p className="hint">{error}</p>}
          {code && !models.length && <p className="hint">The models show up here once the machine answers.</p>}
          {loading && <Loading label="Loading the models" />}
          {!code && !loading && !error && !models.length && <p className="hint">This account can't use any models yet. An administrator can grant access on the server.</p>}
          {shown.map((m) => (
            <button key={m.id} aria-pressed={m.id === selected} title={m.id} onClick={() => { chooseModel(m.id); setQuery(''); close() }}>
              <span><b>{m.name}</b>{m.description && <small>{m.description}</small>}</span>
              {m.id === selected && <Check size={16} />}
            </button>
          ))}
          {!shown.length && models.length > 0 && <p className="hint">Nothing matches "{query}".</p>}
        </div>
        <div className="panel-foot">
          {code
            ? <span className="hint">Only for this chat</span>
            : <button disabled={!model || preferred === selected} onClick={() => updateSettings({ defaultModel: selected })}>
                {preferred === selected && model ? 'Default for new chats' : 'Use for new chats'}
              </button>}
          <button aria-label="Reload models" title="Reload models" onClick={() => (code ? loadCode() : loadModels())}><RotateCw size={14} /></button>
        </div>
      </>}
    </Popup>
  )
}
