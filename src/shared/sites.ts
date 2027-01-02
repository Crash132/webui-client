import type { Never } from './artifacts.ts'

/**
 * Which places on the web an artifact may be allowed to connect to, as far as their names tell. A site is a name, with
 * its port unless that is the usual one, and `http://` in front when the connection wouldn't be encrypted.
 */

/** The site that a request goes to, or null when it doesn't go over a network. */
export function siteOf(url: string): string | null {
  if (!/^(https?|wss?):/i.test(url) || !URL.canParse(url)) return null
  const { protocol, hostname, port } = new URL(url)
  return `${/^(https|wss):$/.test(protocol) ? '' : 'http://'}${hostname.replace(/\.$/, '')}${port && `:${port}`}`
}

const LOCAL_NAME = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|private|home\.arpa)$/

/**
 * Why a site can't be allowed. Looking a name up already tells its owner something, so where it leads is only found out
 * once the person has allowed it. `isPublic` says whether an address is out on the internet.
 */
export function whyNever(site: string, isPublic: (address: string) => boolean): Never | undefined {
  const [, plain, host = ''] = /^(http:\/\/)?(\[.*\]|[^:]*)/.exec(site)!
  // `URL` writes every address one of these two ways.
  const address = /^\[(.*)\]$/.exec(host)?.[1] ?? /^\d+\.\d+\.\d+\.\d+$/.exec(host)?.[0]
  if (address ? !isPublic(address) : !host.includes('.') || LOCAL_NAME.test(host)) return 'network'
  // Browsers take more for a name than there is, such as "*", which would mean every site in a list of allowed ones.
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host) && !/^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(host)) return 'odd'
  return plain ? 'plain' : undefined
}
