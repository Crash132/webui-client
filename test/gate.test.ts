import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect, createServer, type AddressInfo } from 'node:net'
import { after, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { loader } from './lib/load.ts'

const { load, close } = await loader()
after(close)
const { Gate } = await load<typeof import('../src/main/gate.ts')>('src/main/gate.ts')
const { isPublic, siteOf, whyNever } = await load<typeof import('../src/main/sites.ts')>('src/main/sites.ts')

test('only addresses out on the internet count as public', () => {
  for (const address of ['93.184.216.34', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '64:ff9b::5db8:d822']) assert.equal(isPublic(address), true, address)
  for (const address of [
    '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '127.9.9.9', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.0.1', '198.18.0.1', '224.0.0.251', '255.255.255.255',
    '::', '::1', 'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd12::1', 'ff02::fb', '::ffff:192.168.1.1', '::ffff:8.8.8.8', '64:ff9b::c0a8:101', '64:ff9b::7f00:1', '2002:c0a8:101::1', '2001:0:1::1', 'fec0::1', '', 'example.com'
  ]) assert.equal(isPublic(address), false, address)
})

test('names of sites, and which of them can never be allowed', () => {
  assert.deepEqual(['https://CDN.example.com./x?y', 'wss://a.example:8443/', 'https://a.example:443/', 'http://a.example/', 'ws://a.example:81/', 'https://0x7f.1/', 'https://2130706433/', 'https://bücher.example/', 'file:///x', 'blob:x', 'nonsense'].map(siteOf),
    ['cdn.example.com', 'a.example:8443', 'a.example', 'http://a.example', 'http://a.example:81', '127.0.0.1', '127.0.0.1', 'xn--bcher-kva.example', null, null, null])
  const why = (url: string) => whyNever(siteOf(url)!)
  for (const url of ['https://localhost/', 'http://localhost:3000/', 'https://a.localhost/', 'https://nas/', 'https://printer.local/', 'https://router.lan:8443/', 'https://x.home.arpa/', 'https://0x7f.1/', 'http://192.168.1.1/', 'https://[::1]:80/', 'https://[fd00::1]/', 'https://[::ffff:a00:1]/']) {
    assert.equal(why(url), 'network', url)
  }
  assert.deepEqual([why('http://a.example/'), why('https://*/'), why('https://*.example/'), why('https://a.example"/')].map((x) => x ?? 'fine'), ['plain', 'network', 'odd', 'odd'])
  assert.deepEqual(['https://a.example/', 'https://a_b.example:8443/', 'https://1.1.1.1/'].map(why), [undefined, undefined, undefined])
})

test('the gate connects to the address that was checked, passes everything on, and can end it all', async () => {
  const server = createServer((socket) => { socket.on('error', () => {}); socket.on('data', (data) => socket.write(`echo ${data}`)) }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  const asked: string[] = []
  // This name doesn't exist, so it can only work with the address from here.
  const gate = new Gate(async (host, at) => { asked.push(`${host}:${at}`); if (host !== 'fine.invalid') throw new Error('No.'); return ['127.0.0.1'] })
  const dial = async (bytes: number[]) => {
    const socket = connect(await gate.start(), '127.0.0.1')
    let got = Buffer.alloc(0)
    socket.on('error', () => {})
    socket.on('data', (data: Buffer) => { got = Buffer.concat([got, data]) })
    // One at a time, as a slow network might.
    for (const byte of bytes) { socket.write(Buffer.from([byte])); await wait(1) }
    return { socket, got: async (length: number) => { while (got.length < length && !socket.closed) await wait(5); return got } }
  }
  const to = (host: string, command = 1): number[] => [5, 2, 0, 2, 5, command, 0, 3, host.length, ...Buffer.from(host), port >> 8, port & 255]

  const fine = await dial(to('fine.invalid'))
  assert.deepEqual([...(await fine.got(12)).subarray(0, 4)], [5, 0, 5, 0])
  fine.socket.write('hello')
  assert.equal((await fine.got(22)).subarray(12).toString(), 'echo hello')
  assert.deepEqual([...(await (await dial(to('evil.invalid'))).got(12)).subarray(0, 4)], [5, 0, 5, 2])
  assert.deepEqual([...(await (await dial(to('fine.invalid', 3))).got(12)).subarray(0, 4)], [5, 0, 5, 2], 'only plain connections')
  assert.deepEqual([...(await (await dial([5, 1, 0, 5, 1, 0, 1, 127, 0, 0, 1, port >> 8, port & 255])).got(12)).subarray(0, 4)], [5, 0, 5, 2])
  assert.equal((await (await dial([71, 69, 84, 32, 47])).got(1)).length, 0, 'not the kind of proxy that web pages can talk to')
  assert.deepEqual(asked, [`fine.invalid:${port}`, `evil.invalid:${port}`, `127.0.0.1:${port}`])
  gate.drop()
  await until(() => fine.socket.closed)
  server.close()
})

async function until(check: () => boolean): Promise<void> {
  for (const end = Date.now() + 5000; !check(); await wait(5)) if (Date.now() > end) throw new Error('Gave up waiting')
}
