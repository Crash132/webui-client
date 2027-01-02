import type { CertificateProblem } from '../../src/shared/types'

/** A certificate that iOS doesn't trust, as `Certificate` in ios/Yavlo/Certificate.swift describes it. */
export interface Untrusted { host: string; fingerprint: string; problem: string; contents: string }

/** One value in a certificate. Each starts with what it is and how long it is, and most hold more of them. */
interface Value { tag: number; bytes: Uint8Array }

function values(bytes: Uint8Array): Value[] {
  const found: Value[] = []
  for (let at = 0; at < bytes.length;) {
    const tag = bytes[at++]!
    let length = bytes[at++]!
    // Longer than that, this is how many bytes the length itself takes.
    if (length > 127) for (let left = length - 128, sum = length = 0; left > 0; left--) length = sum = sum * 256 + bytes[at++]!
    found.push({ tag, bytes: bytes.subarray(at, at += length) })
  }
  return found
}

const [VERSION, SIXTEEN_BIT_TEXT] = [0xa0, 0x1e]
/** What a name is made of, best first: the common name, the organization, and its unit. */
const PARTS = ['85,4,3', '85,4,10', '85,4,11']

function nameIn({ bytes }: Value): string {
  const parts = new Map(values(bytes).flatMap((set) => values(set.bytes)).map((pair) => {
    const [kind, value] = values(pair.bytes) as [Value, Value]
    return [kind.bytes.join(), new TextDecoder(value.tag === SIXTEEN_BIT_TEXT ? 'utf-16be' : 'utf-8').decode(value.bytes)]
  }))
  return PARTS.map((part) => parts.get(part)).find(Boolean) ?? ''
}

/** Who a certificate (X.509) is for and who issued it. iOS has no function for the latter. */
export function namesIn(contents: Uint8Array): { subject: string; issuer: string } {
  try {
    const [certificate] = values(contents)
    const [main] = values(certificate!.bytes)
    const [, , issuer, , subject] = values(main!.bytes).filter(({ tag }) => tag !== VERSION)
    return { subject: nameIn(subject!), issuer: nameIn(issuer!) }
  } catch {
    return { subject: '', issuer: '' }
  }
}

export const readCertificate = ({ host, fingerprint, problem, contents }: Untrusted): CertificateProblem =>
  ({ host, fingerprint, reason: problem, ...namesIn(Uint8Array.from(atob(contents), (c) => c.charCodeAt(0))) })
