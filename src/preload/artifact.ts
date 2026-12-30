import { ipcRenderer } from 'electron'

/**
 * Runs in the empty page of ours that holds an artifact's frame (src/main/artifact.ts), out of reach of the frame.
 * It passes messages between the artifact and the app, the way the web page does, and hands nothing else over.
 */

let page = 0
let port: MessagePort | null = null

/** What came from the page, as plain data. */
const plain = (value: unknown): unknown => {
  try { return JSON.parse(JSON.stringify(value) ?? 'null') } catch { return null }
}

addEventListener('message', ({ source, data }: MessageEvent) => {
  const frame = document.querySelector('iframe')?.contentWindow
  if (!frame || source !== frame || data?.type !== 'artifact:connect') return
  port?.close()
  port = null
  ipcRenderer.send('artifact-connect', ++page, String(data.path))
})

ipcRenderer.on('artifact', (_event, to: number, message: { type: string; state?: unknown }) => {
  if (to !== page) return
  if (message.type !== 'connected') return port?.postMessage(message)
  const channel = new MessageChannel()
  port = channel.port1
  channel.port1.onmessage = ({ data }) => { if (to === page) ipcRenderer.send('artifact-message', to, plain(data)) }
  document.querySelector('iframe')?.contentWindow?.postMessage({ type: 'artifact:connected', state: message.state }, '*', [channel.port2])
})
