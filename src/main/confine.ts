import type { Session, WebContents } from 'electron'

const isWebPage = (url: string): boolean => /^https?:/i.test(url) && URL.canParse(url)

/** Keeps pages that aren't ours from asking for the camera, opening other apps and the like. */
export function denyPermissions(ses: Session): void {
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
}

/** Lets a window, and every pop-up it opens, go to web pages and nowhere else. */
export function confineToWeb(contents: WebContents): void {
  contents.on('will-frame-navigate', (event) => {
    // Pages fill empty frames of their own by script.
    const empty = !event.isMainFrame && /^about:(blank|srcdoc)$/.test(event.url)
    if (!empty && !isWebPage(event.url)) event.preventDefault()
  })
  contents.on('will-redirect', (event) => { if (!isWebPage(event.url)) event.preventDefault() })
  // Some sign-ins open an empty pop-up first and send it to the right page after that.
  contents.setWindowOpenHandler(({ url }) => isWebPage(url) || url === 'about:blank'
    ? {
        action: 'allow',
        overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } }
      }
    : { action: 'deny' })
  contents.on('did-create-window', (popup) => confineToWeb(popup.webContents))
}
