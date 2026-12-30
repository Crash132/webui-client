/** Hosts that commonly run plain HTTP on a home or office network. */
function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h) || h.startsWith('fe80:')) return true
  if (/^(127|10)\.\d+\.\d+\.\d+$/.test(h) || /^192\.168\.\d+\.\d+$/.test(h)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h)) return true
  // 100.64.0.0/10, which Tailscale uses.
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(h)) return true
  return !h.includes('.') || /\.(local|lan|home|internal|home\.arpa)$/.test(h)
}

/** Whether what is sent to a server can be read on the way there. Nothing leaves this computer for a server that runs on it. */
export function isUnencrypted(server: string): boolean {
  const { protocol, hostname } = new URL(server)
  return protocol === 'http:' && !/^(127\.\d+\.\d+\.\d+|\[::1\]|(.+\.)?localhost)$/.test(hostname)
}

/**
 * Turns what someone typed into server addresses to try, best first.
 * A public host typed without a scheme is only ever tried over HTTPS, so a password
 * is never sent in the clear unless http:// was typed on purpose. A private one gets HTTP as its second choice.
 */
export function serverCandidates(input: string): string[] {
  const text = input.trim()
  if (!text) return []
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
  if (hasScheme && !/^https?:\/\//i.test(text)) return []
  let url: URL
  try {
    url = new URL(hasScheme ? text : `https://${text}`)
  } catch {
    return []
  }
  if (!url.hostname) return []
  // People paste the address of whatever page they are on.
  const path = url.pathname.replace(/\/(auth|c|chat|admin|workspace|api|notes|channels|home)(\/.*)?$/, '').replace(/\/+$/, '')
  const at = (scheme: string): string => `${scheme}//${url.host}${path}`
  if (hasScheme) return [at(url.protocol)]
  if (!isPrivateHost(url.hostname)) return [at('https:')]
  // "https://host:80" drops nothing, but "https://host:443" does; both are fine to retry as is.
  return [at('https:'), at('http:')]
}
