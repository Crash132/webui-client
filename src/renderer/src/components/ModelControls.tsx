import { Check, ChevronDown, SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ownDefault, shownOption, type Control } from '../../../shared/controls'
import { currentChat, modelOf, pickOption, useStore } from '../lib/store'
import { Popup } from './ui'

/** The choices the server offers for this model, such as how long it thinks. Most models have none. */
export function ModelControls() {
  const model = useStore((s) => modelOf(currentChat(s), s))
  if (!model) return null
  return Object.entries(model.controls).map(([id, control]) => <Picker key={`${model.id} ${id}`} model={model.id} id={id} control={control} />)
}

interface Props { control: Control; picked: string | null; pick: (option: string | null) => void }

function Picker({ model, id, control }: { model: string; id: string; control: Control }) {
  const picked = useStore((s) => shownOption(s.picks, model, id, control))
  const label = control.options.find((o) => o.id === picked)?.label ?? 'Default'
  const pick = (option: string | null): void => pickOption(model, id, option)
  return (
    <Popup label={`${control.label}: ${label}`} className="control-picker" panelClass="menu model-control"
      button={<><SlidersHorizontal size={15} /><span>{control.label}</span> <b>{label}</b><ChevronDown size={14} /></>}>
      {(close) => <>
        {control.description && <p className="hint">{control.description}</p>}
        {control.display === 'slider'
          ? <Slider control={control} picked={picked} pick={pick} />
          : <Menu control={control} picked={picked} pick={(option) => { pick(option); close() }} />}
      </>}
    </Popup>
  )
}

/** Goes back to the model's default, unless the server has an option for that. */
function DefaultOption({ control, picked, pick }: Props) {
  if (ownDefault(control) !== null) return null
  const name = control.options.find((o) => o.id === control.default)?.label
  return (
    <button role="menuitemradio" aria-checked={picked === null} onClick={() => pick(null)}>
      <span className="grow">Default{name && <small> · {name}</small>}</span>{picked === null && <Check size={16} />}
    </button>
  )
}

function Menu(props: Props) {
  const { control, picked, pick } = props
  return (
    <div role="menu" aria-label={control.label}>
      <DefaultOption {...props} />
      {control.options.map((option) => (
        <button key={option.id} role="menuitemradio" aria-checked={option.id === picked} onClick={() => pick(option.id)}>
          <span className="grow">{option.label}</span>{option.id === picked && <Check size={16} />}
        </button>
      ))}
    </div>
  )
}

function Slider(props: Props) {
  const { control: { label, options, default: fallback }, picked, pick } = props
  const at = Math.max(0, options.findIndex((o) => o.id === (picked ?? fallback)))
  const [value, setValue] = useState(at)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => setValue(at), [at])
  // A click where the slider already is picks that option too, and isn't a change.
  const choose = (): void => { const option = options[Number(input.current!.value)]!.id; if (option !== picked) pick(option) }
  return <>
    <div className="slider">
      <input ref={input} type="range" min={0} max={options.length - 1} step={1} value={value} aria-label={label}
        aria-valuetext={picked === null && value === at ? 'Default' : options[value]?.label}
        onChange={(e) => { setValue(Number(e.target.value)); choose() }} onPointerUp={choose} />
      <div aria-hidden="true"><span>{options[0]!.label}</span><span>{options.at(-1)!.label}</span></div>
    </div>
    <DefaultOption {...props} />
  </>
}
