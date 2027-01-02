import { BlockList, isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { Never } from '../shared/artifacts'
import { whyNever as why } from '../shared/sites'

export { siteOf } from '../shared/sites'

const list = (...ranges: string[]): BlockList => {
  const blocked = new BlockList()
  for (const range of ranges) {
    const [address, bits] = range.split('/') as [string, string]
    blocked.addSubnet(address, Number(bits), isIP(address) === 6 ? 'ipv6' : 'ipv4')
  }
  return blocked
}

/** Everything that isn't an address of a computer on the internet, from IANA's lists of special addresses. */
const RESERVED = list(
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
  '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20'
)
/** All the others of these are private, local or not in use. */
const INTERNET6 = list('2000::/3')
/** Networks with IPv6 alone reach IPv4 through these, with the IPv4 address at the end. */
const NAT64 = list('64:ff9b::/96')

/** The networks this computer is on. With IPv6, the printer next to it can have an address like any on the internet. */
function nearby(): BlockList {
  const own = new BlockList()
  for (const { address, cidr, family } of Object.values(networkInterfaces()).flatMap((all) => all ?? [])) {
    const type = family === 'IPv6' ? 'ipv6' : 'ipv4'
    own.addAddress(address, type)
    const bits = Number(cidr?.split('/')[1])
    // Some VPNs say that all of the internet is their network.
    if (bits >= (type === 'ipv6' ? 32 : 8)) own.addSubnet(address, bits, type)
  }
  return own
}

/** The IPv4 address at the end of an IPv6 one. */
function lastFour(address: string): string {
  const { hostname } = new URL(`http://[${address}]`) // Always written the same way.
  const [high = '0', low = '0'] = hostname.slice(1, -1).split(':').slice(-2)
  const number = (parseInt(high || '0', 16) << 16 | parseInt(low || '0', 16)) >>> 0
  return [24, 16, 8, 0].map((shift) => number >>> shift & 255).join('.')
}

/** Whether an address is out on the internet, and not on this computer or a network that it is on. */
export function isPublic(address: string): boolean {
  const kind = isIP(address)
  if (!kind || address.includes('%')) return false
  const type = kind === 6 ? 'ipv6' : 'ipv4'
  if (kind === 6 && NAT64.check(address, type)) return isPublic(lastFour(address))
  if (kind === 6 && !INTERNET6.check(address, type)) return false
  return !RESERVED.check(address, type) && !nearby().check(address, type)
}

/** Why a site can't be allowed, as far as its name tells. */
export const whyNever = (site: string): Never | undefined => why(site, isPublic)
