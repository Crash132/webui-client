import { app, shell } from 'electron'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync, renameSync } from 'node:fs'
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
      // First, because the Dock would follow the old app into the Trash.
      if (await updateDock(oldPath, newPath)) run('/usr/bin/killall', ['-KILL', 'Dock'])
      await shell.trashItem(oldPath)
      return false
    }
    if (basename(current) !== basename(oldPath)) return false // It keeps a name that the user gave it.
    const args = app.getLoginItemSettings().wasOpenedAtLogin ? ['-g', newPath, '--args', hiddenFlag] : [newPath]
    if (existsSync(newPath)) {
      if (!isThisApp(newPath)) return false
      openAfterwards(args) // Both are here. The other one clears this one away.
      app.exit()
      return true
    }
    accessSync(dirname(current), constants.W_OK) // Before anything points to the new name.
    forgetLoginItem()
    // The app's helper processes crash if this happens while they are starting.
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const dockChanged = await updateDock(oldPath, newPath)
    const opening = openAfterwards(args, dockChanged)
    try {
      renameSync(oldPath, newPath)
    } catch (e) {
      opening.kill()
      throw e
    }
    // Without its files where they were, the app crashes within moments, and closing normally takes longer than that.
    // Nothing is open yet that would have to be saved.
    process.kill(process.pid, 'SIGKILL')
    return true
  } catch (e) {
    console.error('Could not rename the app:', e)
    return false
  }
}

/**
 * Repairs the app's icons in the Windows taskbar. The installer corrects the one with the usual file name. But if
 * Windows couldn't read the new .exe right then, it goes on showing a blank page until the shortcut is written again.
 * A shortcut with another file name would still point to the old .exe.
 */
export function repairTaskbar(): void {
  if (process.platform !== 'win32' || !app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE) return
  const folder = join(app.getPath('appData'), 'Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar')
  const exe = process.execPath
  const ours = [exe, join(dirname(exe), 'WebUI Client.exe')].map((path) => path.toLowerCase())
  for (const name of existsSync(folder) ? readdirSync(folder) : []) {
    if (!name.toLowerCase().endsWith('.lnk')) continue
    try {
      const { target, description } = shell.readShortcutLink(join(folder, name))
      // The description, which the installer sets to something else, shows that this has been done.
      if (!ours.includes(target.toLowerCase()) || (target.toLowerCase() === ours[0] && description === APP_NAME)) continue
      shell.writeShortcutLink(join(folder, name), 'update', { target: exe, icon: exe, iconIndex: 0, description: APP_NAME })
    } catch (e) {
      console.error(`Could not repair ${name} in the taskbar:`, e)
    }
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

/**
 * Returns whether the Dock's settings changed. It then has to be stopped with SIGKILL, and starts again by itself.
 * When it closes in any other way, it saves what it knows over any change made here. So it gets to save first.
 */
async function updateDock(from: string, to: string): Promise<boolean> {
  try {
    // It also shows apps that are only open, and may not have saved those yet.
    const dock = Number(run('/usr/bin/pgrep', ['-x', '-U', String(process.getuid!()), 'Dock']).trim().split('\n')[0])
    process.kill(dock)
    for (let i = 0; i < 50 && isAlive(dock); i++) await new Promise((resolve) => setTimeout(resolve, 100))
    const settings = run('/usr/bin/defaults', ['export', 'com.apple.dock', '-'])
    const moved = moveInDock(settings, from, to)
    if (moved === settings) return false
    run('/usr/bin/defaults', ['import', 'com.apple.dock', '-'], moved)
    return true
  } catch (e) {
    console.error('Could not update the Dock:', e)
    return false
  }
}

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/**
 * Opens the app again once this one has closed. For a moment, macOS can still think that this one is running and refuse
 * to open another, so it tries more than once.
 */
function openAfterwards(args: string[], restartDock = false): ChildProcess {
  const script = `while kill -0 "$0" 2> /dev/null; do sleep 0.1; done
    ${restartDock ? '/usr/bin/killall -KILL Dock' : ''}
    for try in 1 2 3 4 5 6 7 8 9 10; do /usr/bin/open "$@" && exit; sleep 1; done`
  const child = spawn('/bin/sh', ['-c', script, String(process.pid), ...args], { detached: true, stdio: 'ignore' })
  child.unref()
  return child
}
