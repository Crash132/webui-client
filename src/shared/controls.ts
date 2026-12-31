import { errorMessage } from './errors.ts'

/**
 * Model controls (Open WebUI 0.14 and later): choices such as how long to think, which an administrator sets up
 * for a model. Which ones there are, and what they are called, is all up to the server.
 */
export interface Control {
  display: 'menu' | 'slider'
  label: string
  description?: string
  /** The option the server uses when nothing is picked. */
  default?: string
  /** In the order to show them. */
  options: { id: string; label: string }[]
}
export type Controls = Record<string, Control>

/** What the user picked: model ID, then control ID, then option ID. Nothing there means the model's default. */
export type Picks = Record<string, Record<string, string>>

const isObject = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined)

/** The controls of a model from /api/models. Like the web page, none for functions and people's own connections. */
export function controlsOf(model: any): Controls {
  const raw = model?.info?.params?.model_controls
  if (!isObject(raw) || model.pipe || model.owner_id) return {}
  const controls: Controls = {}
  for (const [id, control] of Object.entries(raw)) {
    if (!isObject(control?.options)) continue
    const options = Object.entries<any>(control.options).map(([option, value]) => ({ id: option, label: text(value?.label) ?? option }))
    if (!options.length) continue
    controls[id] = {
      display: control.display === 'slider' && options.length > 1 ? 'slider' : 'menu',
      label: text(control.label) ?? id,
      ...(text(control.description) ? { description: control.description } : {}),
      ...(options.some((option) => option.id === control.default) ? { default: control.default } : {}),
      options
    }
  }
  return controls
}

/** The picks in the user's settings, where the web page keeps them too. */
export function picksIn(settings: any): Picks {
  const raw = settings?.ui?.params?.model_controls
  return isObject(raw) ? Object.fromEntries(Object.entries(raw).filter(([, picks]) => isObject(picks))) : {}
}

/** Picks an option, or goes back to the default if there is none. */
export function withPick(picks: Picks, model: string, control: string, option: string | null): Picks {
  const { [control]: _, ...others } = picks[model] ?? {}
  return { ...picks, [model]: option === null ? others : { ...others, [control]: option } }
}

/** The picked option, if there is one and the model still has it. */
export function pickedOption(picks: Picks, model: string, id: string, control: Control): string | null {
  const option = picks[model]?.[id]
  return control.options.some((o) => o.id === option) ? option! : null
}

/** The server's own option called Default. Coding agents have one, and then the app doesn't add another. */
export const ownDefault = (control: Control): string | null =>
  control.options.find((o) => o.label.trim().toLowerCase() === 'default')?.id ?? null

/** The option to show as chosen, or null for the Default that the app adds. */
export function shownOption(picks: Picks, model: string, id: string, control: Control): string | null {
  const own = ownDefault(control)
  return pickedOption(picks, model, id, control) ?? (own === null ? null : control.default ?? own)
}

/**
 * What to send with a message. The server refuses options it no longer has, so those are left out: the app shows
 * them as Default too. Other models' picks go along because the server may hand the message on to one of them.
 */
export function picksToSend(picks: Picks, controls: Record<string, Controls>): Picks {
  const out: Picks = {}
  for (const [model, own] of Object.entries(controls)) {
    const options = Object.entries(own).flatMap(([id, control]) => {
      const option = pickedOption(picks, model, id, control)
      return option === null ? [] : [[id, option]]
    })
    if (options.length) out[model] = Object.fromEntries(options)
  }
  return out
}

/** What to save. The server replaces `params` as a whole, so everything else in it has to be sent back. */
export const settingsWithPicks = (settings: any, picks: Picks): object =>
  ({ ui: { params: { ...settings?.ui?.params, model_controls: picks } } })

/** Whether a reply failed because the server no longer has an option that was picked. */
export const optionGone = (error: unknown): boolean =>
  /\bModel control .+: the selected option is no longer available/.test(errorMessage(error, ''))
