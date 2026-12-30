/**
 * What someone set up on the web page for their messages: a system prompt and parameters, for one chat or for all
 * of them. Put together the way the web page does it (Chat.svelte: `sendMessageSocket`), with this app's own
 * settings in between: the chat's come first, then the ones made here, then those for all chats.
 */

type Values = Record<string, unknown>

/** The `ui` part of the user's settings on the server. */
export interface WebSettings { system?: string | null; params?: Values | null; [other: string]: unknown }

/** Something that was never set can be there as null. */
const known = (params: Values | null | undefined): Values =>
  Object.fromEntries(Object.entries(params ?? {}).filter(([, value]) => value != null))

export function systemPrompt(chat: Values | null | undefined, own: string, web: WebSettings | null | undefined): string {
  return [chat?.system, own, web?.system].map((text) => (typeof text === 'string' ? text.trim() : '')).find(Boolean) ?? ''
}

export function paramsFor(chat: Values | null | undefined, temperature: number | null, web: WebSettings | null | undefined): Values {
  // Whether tools have to ask and which options are picked is decided elsewhere. The system prompt goes with the messages.
  const { system: _system, tool_approval_mode: _mode, model_controls: _picks, stop, ...params } =
    { ...known(web?.params), ...known({ temperature }), ...known(chat) }
  const words = stopWords(stop)
  return { ...params, ...(words.length ? { stop: words } : {}) }
}

/** Written on the web page as a list with commas, with "\n" for a new line. */
function stopWords(stop: unknown): string[] {
  const words = Array.isArray(stop) ? stop.map(String) : typeof stop === 'string' ? stop.split(',').map((word) => word.trim()) : []
  return words.filter(Boolean).map((word) => {
    try { return decodeURIComponent(JSON.parse(`"${word.replace(/"/g, '\\"')}"`)) } catch { return word }
  })
}

/** Whether the server gets the reply bit by bit. Here only the model comes before the person. */
export function streams(model: Values | null | undefined, chat: Values | null | undefined, web: WebSettings | null | undefined): boolean {
  return (model?.stream_response ?? chat?.stream_response ?? web?.params?.stream_response) !== false
}
