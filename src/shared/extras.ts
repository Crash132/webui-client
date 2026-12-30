import { runsReplies, since, type ModelInfo } from './native.ts'
import type { ServerConfig, User } from './types.ts'

/**
 * What a model may use for a reply, put together the way the web page does it (Chat.svelte: `setDefaults`,
 * `getFeatures` and `sendMessageSocket`). All of it comes from the server's answers, so an administrator's
 * changes count from the next message on.
 */

export type Feature = 'web_search' | 'image_generation' | 'video_generation' | 'code_interpreter'

/** Whether the server has a feature, for this person and this model. */
export function allows(feature: Feature, config: ServerConfig | undefined, user: User | null | undefined, model: ModelInfo | undefined): boolean {
  if (!config?.features[`enable_${feature}`] || model?.meta?.capabilities?.[feature] === false) return false
  // What older servers make for a message they announce to the web page alone.
  if (feature !== 'web_search' && !runsReplies(config.version)) return false
  // Pyodide runs code inside the web page, so there would be nothing here to run it.
  if (feature === 'code_interpreter' && (config.code?.interpreter_engine ?? 'pyodide') === 'pyodide') return false
  return user?.role === 'admin' || !!user?.permissions?.features?.[feature]
}

/** Whether a feature is on until someone switches it off, which is up to the model's settings. */
export const onByDefault = (feature: Feature, model: ModelInfo | undefined): boolean => !!model?.meta?.defaultFeatureIds?.includes(feature)

/** What the server said right before a message is sent. */
export interface Offer {
  tools: { id: string; authenticated?: boolean }[]
  skills: { id: string; is_active?: boolean }[]
  /** The user's settings from the web page. */
  settings: any
}

export interface Extras {
  features: Record<string, unknown>
  tool_ids?: string[]
  filter_ids?: string[]
  skill_ids?: string[]
}

/** Goes with a message if there is no telling what the server allows now. */
export const NO_EXTRAS: Extras = { features: { web_search: false, image_generation: false, video_generation: false, code_interpreter: false, memory: false } }

interface About {
  config: ServerConfig
  user: User | null
  model: { info?: ModelInfo; filters: string[] } | undefined
  offer: Offer
  /** False for a chat that the server gives no tools. */
  tools: boolean
  webSearch: boolean
  images: boolean
}

export function extrasFor({ config, user, model, offer, tools, webSearch, images }: About): Extras {
  // Without the model there is no telling what it may use.
  if (!model) return NO_EXTRAS
  const { features } = config
  const meta = model.info?.meta
  const ui = offer.settings?.ui
  const on = (feature: Feature, wanted = onByDefault(feature, model.info)): boolean =>
    tools && wanted && allows(feature, config, user, model.info)
  // Which model makes them. Without one, the server uses its own choice.
  const by = (id: string | undefined): true | { model: string } => (id ? { model: id } : true)

  // The user's own tools are for models that have no list, not for ones whose list is empty.
  const chosen: string[] = meta?.toolIds ?? (Array.isArray(ui?.tools) ? ui.tools : [])
  const ready = new Set(offer.tools.filter((tool) => tool.authenticated !== false).map((tool) => tool.id))
  const toolIds = !tools ? [] : [...new Set(chosen)].filter((id) =>
    ready.has(id) && features[id.startsWith('server:') ? 'enable_tool_servers' : 'enable_tools'] !== false)
  const filterIds = features.enable_functions === false ? [] : (meta?.defaultFilterIds ?? []).filter((id) => model.filters.includes(id))
  const active = new Set(offer.skills.filter((skill) => skill.is_active !== false).map((skill) => skill.id))
  const skillIds = (meta?.skillIds ?? []).filter((id) => active.has(id))

  const remembers = features.enable_memories !== false && meta?.capabilities?.memory !== false &&
    (user?.role === 'admin' || user?.permissions?.features?.memories !== false)
  return {
    features: {
      web_search: webSearch,
      image_generation: on('image_generation', images) && by(meta?.imageModelId),
      video_generation: on('video_generation') && by(meta?.videoModelId),
      code_interpreter: on('code_interpreter'),
      // Before 0.13 it was off until someone switched it on.
      memory: tools && remembers && !!(ui?.memory ?? (since(config.version, 13) && features.enable_memories))
    },
    ...(toolIds.length ? { tool_ids: toolIds } : {}),
    ...(filterIds.length ? { filter_ids: filterIds } : {}),
    ...(skillIds.length ? { skill_ids: skillIds } : {})
  }
}
