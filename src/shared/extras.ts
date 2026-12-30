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

export interface ServerTool {
  id: string
  name?: string
  /** False if the person has to sign in to it first. */
  authenticated?: boolean
}

/** What the server said right before a message is sent. */
export interface Offer {
  tools: ServerTool[]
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

/** The tools a model is set up with, whether they can be used now or not. */
function chosenTools(config: ServerConfig, model: ModelInfo | undefined, ui: any): string[] {
  // The user's own tools are for models that have no list, not for ones whose list is empty.
  const chosen: string[] = model?.meta?.toolIds ?? (Array.isArray(ui?.tools) ? ui.tools : [])
  return [...new Set(chosen)].filter((id) => config.features[id.startsWith('server:') ? 'enable_tool_servers' : 'enable_tools'] !== false)
}

/** Those of its tools that it has to do without until the person signs in to them. */
export function signInsFor(config: ServerConfig | undefined, model: ModelInfo | undefined, tools: ServerTool[], ui: unknown): ServerTool[] {
  if (!config) return []
  const chosen = chosenTools(config, model, ui)
  return tools.filter((tool) => tool.authenticated === false && chosen.includes(tool.id))
}

/** Where to sign in to a tool, on the server's own address. */
export function signInAddress(server: string, id: string): string {
  // Without a sign-in of its own, a tool uses the one to the server.
  return id.startsWith('server:mcp:') ? `${server}/oauth/clients/mcp:${encodeURIComponent(id.split(':').at(-1)!)}/authorize` : server
}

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

  const ready = new Set(offer.tools.filter((tool) => tool.authenticated !== false).map((tool) => tool.id))
  const toolIds = tools ? chosenTools(config, model.info, ui).filter((id) => ready.has(id)) : []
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
