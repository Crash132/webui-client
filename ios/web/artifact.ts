/**
 * Runs in every page of an artifact's web view, out of reach of the pages themselves (ios/Yavlo/Artifact.swift). In the
 * empty page of ours around the artifact, it does what src/preload/artifact.ts does on the desktop: it passes messages
 * on. In the artifact, it notices what someone does and what the page isn't allowed to load. Swift gets this file as it
 * is, so it can't import anything.
 */

const post = (news: object): void => (window as any).webkit.messageHandlers.artifact.postMessage(news)

/** What came from the page, as text. */
const plain = (value: unknown): string => {
  try { return JSON.stringify(value) ?? 'null' } catch { return 'null' }
}

if (window === top) {
  let page = 0
  let port: MessagePort | null = null
  const frame = (): Window | null | undefined => document.querySelector('iframe')?.contentWindow

  addEventListener('message', ({ source, data }: MessageEvent) => {
    if (!source || source !== frame() || data?.type !== 'artifact:connect') return
    port?.close()
    port = null
    post({ type: 'connect', page: ++page, path: String(data.path) })
  })

  Object.assign(window, {
    hear(to: number, message: { type: string; state?: unknown }) {
      if (to !== page) return
      if (message.type !== 'connected') return port?.postMessage(message)
      const channel = new MessageChannel()
      port = channel.port1
      channel.port1.onmessage = ({ data }) => { if (to === page) post({ type: 'message', page: to, data: plain(data) }) }
      frame()?.postMessage({ type: 'artifact:connected', state: message.state }, '*', [channel.port2])
    }
  })
} else {
  if (parent === top) post({ type: 'frame' })
  // A page can send events like these itself. Those aren't trusted. Not every tap comes with a `pointerdown`, for example
  // not one by VoiceOver, but always with what a mouse would do.
  for (const type of ['pointerdown', 'mousedown', 'keydown']) addEventListener(type, ({ isTrusted }) => { if (isTrusted) post({ type: 'touch' }) }, true)
  addEventListener('securitypolicyviolation', ({ isTrusted, blockedURI }) => { if (isTrusted) post({ type: 'blocked', url: blockedURI }) }, true)
  addEventListener('yavlo:print', () => post({ type: 'print' }))
  Object.assign(window, { copy })
}

/** One with a picture from elsewhere can't be read. */
function drawn(canvas: HTMLCanvasElement): string {
  try { return canvas.toDataURL() } catch { return '' }
}

/**
 * The page as it looks right now, to be printed. Its scripts don't run again, so what they have done has to be in the text:
 * what was typed or chosen, what was drawn or only exists in this page, and rules that a style sheet only has in memory.
 */
function copy(): string {
  const root = document.documentElement.cloneNode(true) as HTMLElement
  const copies = root.querySelectorAll('*')
  document.documentElement.querySelectorAll('*').forEach((now, i) => {
    const then = copies[i]!
    if (now instanceof HTMLCanvasElement) {
      const picture = document.createElement('img')
      for (const { name, value } of now.attributes) picture.setAttribute(name, value)
      const { width, height } = getComputedStyle(now)
      picture.style.cssText += `; width: ${width}; height: ${height}`
      picture.src = drawn(now)
      then.replaceWith(picture)
    } else if (now instanceof HTMLImageElement && now.currentSrc.startsWith('blob:')) {
      const canvas = Object.assign(document.createElement('canvas'), { width: now.naturalWidth, height: now.naturalHeight })
      canvas.getContext('2d')?.drawImage(now, 0, 0)
      then.removeAttribute('srcset')
      then.setAttribute('src', drawn(canvas))
    } else if (now instanceof HTMLInputElement) {
      then.toggleAttribute('checked', now.checked)
      if (!/^(file|password)$/.test(now.type)) then.setAttribute('value', now.value)
    } else if (now instanceof HTMLTextAreaElement) then.textContent = now.value
    else if (now instanceof HTMLOptionElement) then.toggleAttribute('selected', now.selected)
    else if (now instanceof HTMLStyleElement && now.sheet) then.textContent = rules([now.sheet])
  })
  root.querySelectorAll('script, base, meta[http-equiv]').forEach((element) => element.remove())
  const more = document.createElement('style')
  more.textContent = rules(document.adoptedStyleSheets)
  const base = document.createElement('base')
  base.href = document.baseURI
  root.querySelector('head')?.prepend(base)
  root.querySelector('head')?.append(more)
  return `<!doctype html>${root.outerHTML}`
}

function rules(sheets: CSSStyleSheet[]): string {
  return sheets.flatMap((sheet) => [...sheet.cssRules]).map((rule) => rule.cssText).join('\n')
}
