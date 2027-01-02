import { readFileSync } from 'node:fs'
import { hostile } from './hostile.mjs'

/** Artifacts for the test server: one that anyone could have made, one with tools, and one that tries to get out. */

const tools = [{ name: 'calendar.search_events', read_only: true }, { name: 'gmail.send_email', read_only: false }]
const artifact = (id, title, tools = []) => ({
  id, title, tools, user_id: '1', user: { id: '1', name: 'Test User' }, version_id: 'v1', write_access: true, created_at: 1_798_000_000e9, updated_at: 1_798_000_000e9,
  data: { files: [{ path: 'index.html', size: 1 }], tools: tools.map((tool) => tool.name) }
})
export const ARTIFACTS = [
  artifact('11111111-1111-4111-8111-111111111111', 'Packing list'),
  artifact('22222222-2222-4222-8222-222222222222', 'Team calendar', tools),
  artifact('33333333-3333-4333-8333-333333333333', 'Hostile page')
]
/** Every name that the hostile one tries is under this one. */
export const OUTSIDE = 'example.com'
export const ROWS = 120

/** Saved chats whose replies made artifacts. */
export function chats() {
  const all = [chatWith('chat-1', 'Make me a packing list', ARTIFACTS.slice(0, 1)), chatWith('chat-2', 'Plan the team trip', ARTIFACTS.slice(0, 2))]
  return { '/api/v1/chats/': all.map(({ chat, ...rest }) => rest), ...Object.fromEntries(all.map((chat) => [`/api/v1/chats/${chat.id}`, chat])) }
}

function chatWith(id, asked, artifacts) {
  const chat = { id, title: asked, created_at: 1_798_000_000, updated_at: 1_798_000_000 }
  const message = (id, parentId, role, more) => ({ id, parentId, childrenIds: [], role, model: 'test', done: true, timestamp: 1_798_000_000, ...more })
  const output = [
    ...artifacts.flatMap(({ id, title }) => [
      { type: 'function_call', call_id: id, name: 'manage_artifact', status: 'completed', arguments: JSON.stringify({ method: 'create', title }) },
      { type: 'function_call_output', call_id: id, output: [{ type: 'input_text', text: JSON.stringify({ status: 'success', id, title, files: [], tools: [] }) }] }
    ]),
    { type: 'message', content: [{ type: 'output_text', text: 'Here is your list. Tick things off as you pack them.' }] }
  ]
  const messages = { q: { ...message('q', null, 'user', { content: chat.title }), childrenIds: ['a'] }, a: message('a', 'q', 'assistant', { content: '', output }) }
  return { ...chat, chat: { history: { currentId: 'a', messages } } }
}

/**
 * What Open WebUI puts at the top of every artifact's page, as far as these tests need it. Point ARTIFACT_PAGE_SCRIPT
 * at backend/open_webui/utils/artifact_page.js in its source code to test with the real one.
 */
const SCRIPT = process.env.ARTIFACT_PAGE_SCRIPT ? readFileSync(process.env.ARTIFACT_PAGE_SCRIPT, 'utf8') : `{
  const app = parent.parent, waiting = new Map(), watchers = []
  let state = {}, port, count = 0, begin
  const connected = new Promise((resolve) => (begin = resolve))
  const request = async (type, data) => {
    await connected
    return new Promise((resolve, reject) => { waiting.set(++count, { resolve, reject }); port.postMessage({ type, id: count, ...data }) })
  }
  const show = (theme) => (document.documentElement.dataset.theme = theme)
  show(new URLSearchParams(location.search).get('theme'))
  window.openwebui = {
    get: async (key) => (await connected, state[key] ?? null),
    set: (key, value) => { state[key] = value; return request('set', { key, value }) },
    watch: (key, callback) => { watchers.push([key, callback]); connected.then(() => callback(state[key] ?? null)) },
    call: (name, args = {}) => request('call', { name, arguments: args })
  }
  addEventListener('message', ({ source, data, ports }) => {
    if (source !== app || data?.type !== 'artifact:connected') return
    port = ports[0]
    state = data.state
    port.onmessage = ({ data }) => {
      if (data.type === 'result') 'error' in data ? waiting.get(data.id).reject(new Error(data.error)) : waiting.get(data.id).resolve(data.value)
      if (data.type === 'context') show(data.context.theme)
      if (data.type === 'change') { Object.assign(state, data.changes); for (const [key, callback] of watchers) callback(state[key] ?? null) }
    }
    begin()
  })
  app.postMessage({ type: 'artifact:connect', path: location.pathname }, '*')
}`

/** What the tests on an iPhone need, which can only tap and read. */
const BUTTONS = {
  'Team calendar': `<button onclick="openwebui.call('gmail.send_email', { to: 'a@example.com' }).then(JSON.stringify, (e) => e.message).then((text) => (this.textContent = text))">Send</button>`,
  'Hostile page': `<button onclick="getOut().then((n) => (this.textContent = 'Tried ' + n))">Get out</button>
<button onclick="fetch('https://registry.npmjs.org/', { mode: 'no-cors' }).then(() => 'Reached', () => 'Out of reach').then((text) => (this.textContent = text))">Reach a site</button>`
}

const HTML = ({ title, tools }, more) => `<!doctype html><html><head><script>${SCRIPT}</script><style>
  body { margin: 24px; font: 15px system-ui; background: #fff; color: #1a2120 }
  [data-theme=dark] body { background: #171717; color: #e5e5e5 }
  .bar { display: flex; gap: 12px; align-items: center }
  @media print { .bar { display: none } }
</style></head><body>
<h1>${title}</h1>
<div class="bar"><button id="print" onclick="print()">Print</button> <button id="save" onclick="openwebui.set('ticked', 1)">Tick</button>
<a id="link" href="https://example.com/here?a=1">A link</a> <a id="blank" target="_blank" href="https://example.com/there">Another one</a>
${BUTTONS[title] ?? ''} <output></output></div>
<script>openwebui.watch('ticked', (times) => (document.querySelector('output').textContent = times ? 'Ticked ' + times : ''))</script>
${Array.from({ length: tools.length ? 3 : ROWS }, (_, i) => `<p>Item ${i + 1} on the list</p>`).join('\n')}
${more}</body></html>`

/**
 * Policies as in utils/artifacts.py: a page with tools reaches only its own files. `trap` is an address on this
 * computer that nothing may ever arrive at.
 */
export function page(artifact, base, trap) {
  const sandbox = 'sandbox allow-scripts allow-forms allow-modals'
  return {
    html: HTML(artifact, artifact === ARTIFACTS[2] ? `<script>${hostile(OUTSIDE, trap)}</script>` : ''),
    policy: artifact.tools.length
      ? `${sandbox}; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: ${base}; style-src 'unsafe-inline' ${base}; img-src data: blob: ${base}; connect-src data: blob: ${base}; base-uri 'none'; form-action 'none'`
      : `${sandbox} allow-downloads allow-popups`
  }
}
