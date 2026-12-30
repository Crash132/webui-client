import { app, shell } from 'electron'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, renameSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { moveInDock } from '../shared/dock'
import { APP_NAME } from '../shared/types'
import { isMac } from './build'

const run = (file: string, args: string[], input = ''): string =>
  execFileSync(file, args, { encoding: 'utf8', timeout: 10_000, input, stdio: ['pipe', 'pipe', 'ignore'] })

/**
 * Up to version 1.5.0 the app was called WebUI Client. On a Mac, an update puts the new version in place under the
 * name that the app already had, so this gives it the new one. It also clears away the old app if the new one was
 * put next to it by hand. On Windows, build/installer.nsh takes care of all that.
 *
 * Returns whether the app is closing, to open again by itself.
 */
export async function finishRename(hiddenFlag: string): Promise<boolean> {
  if (!isMac || !app.isPackaged) return false
  const current = join(process.execPath, '../../..')
  const oldPath = join(dirname(current), 'WebUI Client.app')
  const newPath = join(dirname(current), `${APP_NAME}.app`)
  try {
    if (current === newPath) {
      if (!isThisApp(oldPath)) return false
      forgetLoginItem()
      await updateDock(oldPath, newPath) // First, because the Dock would follow the old app into the Trash.
      await shell.trashItem(oldPath)
      return false
    }
    if (basename(current) !== basename(oldPath)) return false // It keeps a name that the user gave it.
    const { wasOpenedAtLogin } = app.getLoginItemSettings()
    if (existsSync(newPath)) {
      if (!isThisApp(newPath)) return false
      // Both are here. The other one clears this one away.
    } else {
      forgetLoginItem()
      renameSync(oldPath, newPath)
      await updateDock(oldPath, newPath)
    }
    reopen(newPath, wasOpenedAtLogin ? hiddenFlag : undefined)
    return true
  } catch (e) {
    console.error('Could not rename the app:', e)
    return false
  }
}

function isThisApp(path: string): boolean {
  if (!existsSync(path)) return false
  try {
    return run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', join(path, 'Contents/Info.plist')]).trim() === 'com.webuiclient.app'
  } catch {
    return false
  }
}

/** macOS remembers where the app was. If it should open at login, starting up registers it again from its new place. */
function forgetLoginItem(): void {
  if (app.getLoginItemSettings().status === 'enabled') app.setLoginItemSettings({ openAtLogin: false })
}

async function updateDock(from: string, to: string): Promise<void> {
  const settings = (): string => run('/usr/bin/defaults', ['export', 'com.apple.dock', '-'])
  try {
    const before = settings()
    if (moveInDock(before, from, to) === before) return
    // When the Dock closes, it saves what it knows over any change made here. So it gets to save first, and is then
    // stopped in a way that doesn't let it save again. It starts again by itself.
    const dock = Number(run('/usr/bin/pgrep', ['-x', '-U', String(process.getuid!()), 'Dock']).trim().split('\n')[0])
    process.kill(dock)
    for (let i = 0; i < 50 && isAlive(dock); i++) await new Promise((resolve) => setTimeout(resolve, 100))
    run('/usr/bin/defaults', ['import', 'com.apple.dock', '-'], moveInDock(settings(), from, to))
    run('/usr/bin/killall', ['-KILL', 'Dock'])
  } catch (e) {
    console.error('Could not update the Dock:', e)
  }
}

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** The running app still has its old path everywhere, so it has to close first. */
function reopen(path: string, hiddenFlag?: string): void {
  const args = hiddenFlag ? ['-g', path, '--args', hiddenFlag] : [path]
  spawn('/bin/sh', ['-c', 'while kill -0 "$0" 2> /dev/null; do sleep 0.1; done; exec /usr/bin/open "$@"', String(process.pid), ...args],
    { detached: true, stdio: 'ignore' }).unref()
  app.exit()
}
