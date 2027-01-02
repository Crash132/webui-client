import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { namesIn, readCertificate } from '../web/certificate.ts'

/** A certificate with these names, made by OpenSSL. */
function make(subject: string, ...more: string[]): Uint8Array {
  const folder = mkdtempSync(join(tmpdir(), 'yavlo-'))
  try {
    return execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(folder, 'key'), '-outform', 'DER', '-days', '30', '-utf8', '-subj', subject, ...more], { stdio: ['ignore', 'pipe', 'ignore'] })
  } finally {
    rmSync(folder, { recursive: true })
  }
}

test('reads who a certificate is for and who issued it', () => {
  assert.deepEqual(namesIn(make('/C=DE/O=Me/CN=homelab.local')), { subject: 'homelab.local', issuer: 'homelab.local' })
  // Without the usual name, whatever comes closest.
  assert.deepEqual(namesIn(make('/C=DE/O=Jürgens Büro/OU=Keller')), { subject: 'Jürgens Büro', issuer: 'Jürgens Büro' })
  assert.equal(namesIn(make('/C=DE')).subject, '')
})

test('tells the two apart', () => {
  const folder = mkdtempSync(join(tmpdir(), 'yavlo-'))
  const at = (name: string): string => join(folder, name)
  const openssl = (...args: string[]): Buffer => execFileSync('openssl', args, { stdio: ['ignore', 'pipe', 'ignore'] })
  try {
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', at('ca.key'), '-out', at('ca'), '-days', '30', '-subj', '/CN=My own authority')
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', at('key'), '-out', at('request'), '-subj', '/CN=server')
    const contents = openssl('x509', '-req', '-in', at('request'), '-CA', at('ca'), '-CAkey', at('ca.key'), '-set_serial', '200000000000000000000001', '-days', '30', '-outform', 'DER')
    assert.deepEqual(readCertificate({ host: 'server', fingerprint: 'sha256/x', problem: 'Not trusted', contents: contents.toString('base64') }),
      { host: 'server', fingerprint: 'sha256/x', reason: 'Not trusted', subject: 'server', issuer: 'My own authority' })
  } finally {
    rmSync(folder, { recursive: true })
  }
})

test('makes do without names it cannot read', () => {
  assert.deepEqual(namesIn(Uint8Array.from([0x30, 0x82, 0x01])), { subject: '', issuer: '' })
  assert.deepEqual(namesIn(new Uint8Array()), { subject: '', issuer: '' })
})
