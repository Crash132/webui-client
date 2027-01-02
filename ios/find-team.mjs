import { createPrivateKey, sign } from 'node:crypto'
import { appendFileSync } from 'node:fs'

/**
 * Finds the team that the iPhone app belongs to, which Xcode needs to sign it. Also shows right at the start whether the
 * key to App Store Connect works, instead of after a long build. Used by .github/workflows/testflight.yml.
 */

const APP = 'app.yavlo.ios'
const { APPLE_API_KEY_P8: key, APPLE_API_KEY_ID: kid, APPLE_API_ISSUER_ID: iss, GITHUB_ENV } = process.env

const fail = (message) => {
  console.log(`::error::${message} See docs/testflight.md.`)
  process.exit(1)
}

const missing = Object.entries({ APPLE_API_KEY_P8: key, APPLE_API_KEY_ID: kid, APPLE_API_ISSUER_ID: iss }).filter(([, value]) => !value).map(([name]) => name)
if (missing.length) fail(`The testflight environment doesn't have all of its secrets yet. Missing: ${missing.join(', ')}.`)

let secret
try { secret = createPrivateKey(key) } catch { fail("APPLE_API_KEY_P8 isn't a key. It has to be everything in the .p8 file, with the BEGIN and END lines.") }

const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
const now = Math.floor(Date.now() / 1000)
const claim = `${part({ alg: 'ES256', kid: kid.trim(), typ: 'JWT' })}.${part({ iss: iss.trim(), iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`
const token = `${claim}.${sign('sha256', Buffer.from(claim), { key: secret, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`

const answer = await fetch(`https://api.appstoreconnect.apple.com/v1/bundleIds?filter[identifier]=${APP}&limit=200`, { headers: { authorization: `Bearer ${token}` } })
const { data = [], errors = [] } = await answer.json().catch(() => ({}))
if (answer.status === 401) fail("App Store Connect doesn't accept the key. The key ID or the issuer ID may belong to another one.")
if (answer.status === 403) fail('The key may not do this. It needs the Admin role.')
if (!answer.ok) fail(`App Store Connect says: ${errors[0]?.detail ?? `error ${answer.status}`}`)
// The server also finds longer ones that start like this.
const team = data.find(({ attributes }) => attributes.identifier === APP)?.attributes.seedId
if (!team) fail(`The account that the key belongs to has no app with the bundle ID ${APP}.`)
console.log(`::add-mask::${team}`)
appendFileSync(GITHUB_ENV, `TEAM=${team}\n`)
console.log('The key works, and the app is there.')
