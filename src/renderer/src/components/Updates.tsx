import { DOWNLOAD_PAGE, type UpdateStatus } from '../../../shared/types'
import { isMac } from '../lib/platform'
import { useStore } from '../lib/store'

export function updateHint(status: UpdateStatus): string {
  switch (status.state) {
    case 'unsupported': return 'Only the installed app updates itself.'
    case 'idle': return status.checked ? 'This is the latest version.' : ''
    case 'checking': return 'Checking for a new version…'
    case 'downloading': return `Downloading version ${status.version}: ${status.percent}%`
    case 'ready': return `Version ${status.version} is ready to install.`
    case 'available': return `Version ${status.version} is out. ${isMac ? 'This test build' : 'The portable app'} has to be replaced by hand.`
    case 'error': return "Couldn't get the update. Check your internet connection and try again."
  }
}

export function UpdateControl({ status }: { status: UpdateStatus }) {
  switch (status.state) {
    case 'ready': return <button className="button primary" onClick={() => window.app.installUpdate()}>Restart to update</button>
    case 'available': return <button className="button" onClick={() => window.app.openExternal(DOWNLOAD_PAGE)}>Open download page</button>
    case 'idle': case 'error': return <button className="button" onClick={() => window.app.checkForUpdates()}>Check now</button>
    default: return null
  }
}

/** Shown above the account button once there is something to do. */
export function UpdateBanner() {
  const status = useStore((s) => s.app?.updates)
  if (status?.state === 'ready') {
    return <div className="update" role="status"><span>Version {status.version} is ready</span>
      <button className="button" title="Closes the app, updates it and opens it again" onClick={() => window.app.installUpdate()}>Restart</button></div>
  }
  if (status?.state === 'available') {
    return <div className="update" role="status"><span>Version {status.version} is out</span>
      <button className="button" onClick={() => window.app.openExternal(DOWNLOAD_PAGE)}>Download</button></div>
  }
  return null
}
