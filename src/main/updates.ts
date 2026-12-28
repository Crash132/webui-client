import { app } from 'electron'
import electronUpdater from 'electron-updater'
import type { UpdateStatus } from '../shared/types'

const FIRST_CHECK = 10_000
const CHECK_EVERY = 4 * 60 * 60 * 1000

/** Errors that mean there is nothing to install, such as a release whose files are still being built. */
const NOTHING_YET = ['ERR_UPDATER_CHANNEL_FILE_NOT_FOUND', 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND', 'ERR_UPDATER_NO_PUBLISHED_VERSIONS']

/**
 * Keeps the installed app up to date from the project's GitHub releases. The download is checked
 * against the hash in the release before it is used. The portable exe can't replace itself, so
 * there this only reports that a newer version exists.
 */
export class Updates {
  status: UpdateStatus = app.isPackaged && process.platform === 'win32' ? { state: 'idle' } : { state: 'unsupported' }
  onChange: (status: UpdateStatus) => void = () => {}
  private portable = !!process.env.PORTABLE_EXECUTABLE_FILE
  private automatic = false
  private timer: NodeJS.Timeout | undefined

  private set(status: UpdateStatus): void {
    this.status = status
    this.onChange(status)
  }

  setAutomatic(on: boolean): void {
    if (this.status.state === 'unsupported') return
    electronUpdater.autoUpdater.autoInstallOnAppQuit = on
    if (on === this.automatic) return
    this.automatic = on
    clearTimeout(this.timer)
    if (on) this.schedule(FIRST_CHECK)
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => {
      this.schedule(CHECK_EVERY)
      void this.check()
    }, delay)
  }

  async check(): Promise<void> {
    if (!['idle', 'error', 'available'].includes(this.status.state)) return
    const { autoUpdater } = electronUpdater
    autoUpdater.autoDownload = false
    // Failures also reject the calls below, which is where they are handled.
    if (!autoUpdater.listenerCount('error')) {
      autoUpdater.on('error', () => {})
      autoUpdater.on('download-progress', ({ percent }) => {
        if (this.status.state === 'downloading') this.set({ ...this.status, percent: Math.floor(percent) })
      })
    }
    this.set({ state: 'checking' })
    try {
      const result = await autoUpdater.checkForUpdates()
      if (!result?.isUpdateAvailable) return this.set({ state: 'idle', checked: true })
      const { version } = result.updateInfo
      if (this.portable) return this.set({ state: 'available', version })
      this.set({ state: 'downloading', version, percent: 0 })
      // The updater only prepares to install on exit if this is on while it downloads.
      autoUpdater.autoInstallOnAppQuit = true
      await autoUpdater.downloadUpdate()
      autoUpdater.autoInstallOnAppQuit = this.automatic
      this.set({ state: 'ready', version })
    } catch (e) {
      if (NOTHING_YET.includes((e as { code?: string }).code ?? '')) return this.set({ state: 'idle', checked: true })
      console.error('Update failed:', e)
      this.set({ state: 'error' })
    }
  }

  /** Closes the app, installs the update without asking anything, and opens the app again. */
  install(): void {
    if (this.status.state === 'ready') electronUpdater.autoUpdater.quitAndInstall(true, true)
  }
}
