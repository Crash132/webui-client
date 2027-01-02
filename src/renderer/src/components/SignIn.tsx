import { ArrowLeft, Globe, KeyRound, LoaderCircle, ShieldAlert } from 'lucide-react'
import { useEffect, useLayoutEffect, useState, type FormEvent } from 'react'
import { isUnencrypted } from '../../../shared/url'
import type { CertificateProblem, Credentials, Server, SignInResult } from '../../../shared/types'
import { isPhone, systemName } from '../lib/platform'
import { getState, signedIn, useStore } from '../lib/store'
import { Logo } from './Logo'

type Step = 'server' | 'certificate' | 'account' | 'code'

export function SignIn() {
  const app = useStore((s) => s.app)!
  const notice = useStore((s) => s.notice)
  const [step, setStep] = useState<Step>(app.server ? 'account' : 'server')
  const [url, setUrl] = useState(app.serverUrl)
  const [server, setServer] = useState<Server | null>(app.server)
  const [certificate, setCertificate] = useState<CertificateProblem | null>(null)
  const [method, setMethod] = useState<'password' | 'ldap' | 'apikey'>('password')
  const [name, setName] = useState('')
  const [secret, setSecret] = useState('')
  const [recovery, setRecovery] = useState(false)
  const [busy, setBusy] = useState<'' | 'form' | 'browser'>('')
  const [error, setError] = useState(notice ?? '')
  const [unreachable, setUnreachable] = useState(app.server ? '' : app.serverUrl)

  const features = server?.config.features ?? {}
  const passwords = features.enable_login_form !== false
  const providers = Object.values(server?.config.oauth?.providers ?? {})

  // Before any of it is drawn, or this could undo what someone picks right away.
  useLayoutEffect(() => { setMethod(passwords ? 'password' : features.enable_ldap ? 'ldap' : 'password') }, [server])
  // A phone gets to a server again once someone is back home, or has turned on a VPN in another app.
  useEffect(() => {
    if (!isPhone || step !== 'server' || busy || !url || url !== unreachable) return
    const again = (): void => void connect()
    for (const sign of ['focus', 'online']) addEventListener(sign, again)
    return () => { for (const sign of ['focus', 'online']) removeEventListener(sign, again) }
  }, [step, busy, url, unreachable])

  async function connect(): Promise<void> {
    setBusy('form'); setError('')
    const result = await window.app.connect(url)
    setBusy('')
    if (result.status === 'error') { setUnreachable(url); return setError(result.message) }
    if (result.status === 'certificate') { setCertificate(result.certificate); return setStep('certificate') }
    setServer(result.server)
    setUrl(result.server.url)
    if (result.user) return signedIn()
    if (result.server.config.features.auth === false) return finish(() => window.app.signIn({ method: 'none' }))
    setStep('account')
  }

  async function finish(run: () => Promise<SignInResult>, how: 'form' | 'browser' = 'form'): Promise<void> {
    setBusy(how); setError('')
    const result = await run()
    setBusy('')
    if (result.status === 'error') return setError(result.message)
    setSecret('')
    if (result.status === 'mfa') return setStep('code')
    await signedIn()
  }

  function submit(event: FormEvent): void {
    event.preventDefault()
    if (busy) return
    if (step === 'server') return void connect()
    if (step === 'code') return void finish(() => window.app.verifyCode(secret, recovery))
    const credentials: Credentials = method === 'apikey' ? { method, key: secret }
      : method === 'ldap' ? { method, user: name, password: secret }
        : { method, email: name, password: secret }
    void finish(() => window.app.signIn(credentials))
  }

  const back = (): void => { setStep('server'); setError(''); setSecret('') }

  return (
    <main className="sign-in">
      <div className="drag" />
      <form onSubmit={submit}>
        <Logo size={44} />

        {step === 'server' && <>
          <h1>Connect to your server</h1>
          <p>Enter the address you use to open Open WebUI in a browser.</p>
          <label>Server address
            <input autoFocus={!isPhone} {...AS_TYPED} inputMode="url" enterKeyHint="go" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://192.168.1.20:3000" />
          </label>
          <ErrorText text={error} />
          <Submit busy={busy === 'form'} disabled={!url.trim()}>Connect</Submit>
        </>}

        {step === 'certificate' && certificate && <>
          <h1><ShieldAlert size={22} /> Certificate not trusted</h1>
          <p>{systemName} can't confirm that <b>{certificate.host}</b> is really your server. That's normal if you made its
            certificate yourself. Otherwise, someone could be intercepting the connection.</p>
          <dl>
            <dt>Issued to</dt><dd>{certificate.subject || 'Unknown'}</dd>
            <dt>Issued by</dt><dd>{certificate.issuer || 'Unknown'}</dd>
            <dt>Fingerprint</dt><dd className="mono">{certificate.fingerprint}</dd>
            <dt>Problem</dt><dd className="mono">{certificate.reason}</dd>
          </dl>
          <div className="actions">
            <button type="button" className="button" onClick={back}>Go back</button>
            <button type="button" className="button danger" onClick={async () => {
              await window.app.trustCertificate(certificate.host, certificate.fingerprint)
              setStep('server')
              await connect()
            }}>Trust this certificate</button>
          </div>
        </>}

        {step === 'account' && server && <>
          <h1>Sign in to {server.config.name}</h1>
          <button type="button" className="server-chip" onClick={back} title="Use a different server">
            <ArrowLeft size={14} /> {server.url.replace(/^https?:\/\//, '')}
          </button>
          {isUnencrypted(server.url) && <p className="note">This server uses HTTP, so others on the network could read what you send.</p>}

          {method === 'password' && passwords && <>
            <label>Email<input autoFocus={!isPhone} type="email" autoComplete="username" value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label>Password<input type="password" autoComplete="current-password" value={secret} onChange={(e) => setSecret(e.target.value)} /></label>
          </>}
          {method === 'ldap' && <>
            <label>Username<input autoFocus={!isPhone} {...AS_TYPED} autoComplete="username" value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label>Password<input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} /></label>
          </>}
          {method === 'apikey' && <label>API key
            <input autoFocus={!isPhone} type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="sk-…" />
            <small>Make one on the web page under Settings → Account.</small>
          </label>}
          <ErrorText text={error} />
          {(passwords || method !== 'password') && <Submit busy={busy === 'form'} disabled={!secret || (method !== 'apikey' && !name)}>Sign in</Submit>}

          {busy === 'browser'
            ? <div className="waiting"><LoaderCircle className="spin" size={16} /> Finish signing in, then come back here.
              <button type="button" className="link" onClick={() => window.app.cancelBrowserSignIn()}>Cancel</button></div>
            : <button type="button" className={`button wide ${passwords || method !== 'password' ? '' : 'primary'}`} disabled={!!busy}
              onClick={() => finish(() => window.app.browserSignIn(), 'browser')}>
              <Globe size={16} /> {providers.length ? `Sign in with ${providers.join(' or ')}` : 'Sign in with browser'}
            </button>}
          <div className="alternatives">
            {method !== 'password' && passwords && <button type="button" className="link" onClick={() => { setMethod('password'); setSecret('') }}>Use email</button>}
            {method !== 'ldap' && !!features.enable_ldap && <button type="button" className="link" onClick={() => { setMethod('ldap'); setSecret('') }}>Use LDAP</button>}
            {method !== 'apikey' && <button type="button" className="link" onClick={() => { setMethod('apikey'); setSecret('') }}><KeyRound size={13} /> Use an API key</button>}
          </div>
        </>}

        {step === 'code' && <>
          <h1>Two-step verification</h1>
          <p>{recovery ? 'Enter one of the recovery codes you saved.' : 'Enter the code from your authenticator app.'}</p>
          <label>{recovery ? 'Recovery code' : 'Code'}
            <input key={String(recovery)} autoFocus={!isPhone} {...AS_TYPED} value={secret} inputMode={recovery ? 'text' : 'numeric'} autoComplete="one-time-code" onChange={(e) => setSecret(e.target.value)} />
          </label>
          <ErrorText text={error} />
          <Submit busy={busy === 'form'} disabled={!secret.trim()}>Verify</Submit>
          <div className="alternatives">
            <button type="button" className="link" onClick={() => { setRecovery(!recovery); setSecret(''); setError('') }}>{recovery ? 'Use authenticator app' : 'Use a recovery code'}</button>
            <button type="button" className="link" onClick={() => { setStep('account'); setSecret(''); setError('') }}>Start over</button>
          </div>
        </>}
      </form>
      <footer>Version {getState().app?.version}</footer>
    </main>
  )
}

/** A phone would take these for words, and correct them. */
const AS_TYPED = { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false }

const ErrorText = ({ text }: { text: string }) => text ? <p className="error" role="alert">{text}</p> : null

const Submit = ({ busy, disabled, children }: { busy: boolean; disabled: boolean; children: string }) =>
  <button className="button primary wide" disabled={busy || disabled}>{busy ? <LoaderCircle className="spin" size={16} /> : children}</button>
