import { spawnSync } from 'node:child_process'
import { existsSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { until } from './launch.mjs'

/**
 * Works the system's own dialogs for printing and saving, the way someone at the keyboard would. `print` prints to a
 * PDF, and `save` saves a file; both call `look` while the dialog is open.
 */
const run = (file, args, input) => {
  const { status, stdout, stderr, error } = spawnSync(file, args, { encoding: 'utf8', timeout: 120_000, input })
  if (status !== 0) throw new Error(`${file} failed: ${error ?? ''} ${stderr} ${stdout}`)
  return stdout.trim()
}

// Needs xdotool and ImageMagick, and a window manager. GTK's dialogs have no names to go by, only places.
const linux = {
  screen: async (file) => void run('import', ['-window', 'root', file]),
  async print(file, look) {
    const at = await window('^Print$')
    await look?.()
    run('xdotool', ['mousemove', '--window', at, '80', '87', 'click', '1'])
    await wait(500)
    run('xdotool', ['mousemove', '--window', at, '582', '487', 'click', '1'])
    await until('the printed file', 20, () => existsSync('output.pdf'))
    await wait(500)
    renameSync('output.pdf', file)
  },
  async save(file, look) {
    const at = await window('Save')
    await look?.()
    run('xdotool', ['windowfocus', '--sync', at, 'key', 'ctrl+a', 'type', file])
    await wait(800)
    // Enter would only pick a suggestion.
    const [width, height] = run('xdotool', ['getwindowgeometry', '--shell', at]).match(/(?<=WIDTH=|HEIGHT=)\d+/g).map(Number)
    run('xdotool', ['mousemove', '--window', at, String(width - 52), String(height - 26), 'click', '1'])
  }
}
const window = (name) => until(`the window ${name}`, 20, () => spawnSync('xdotool', ['search', '--onlyvisible', '--name', name], { encoding: 'utf8' }).stdout.trim().split('\n').at(-1))


const script = (name) => fileURLToPath(new URL(name, import.meta.url))
const mac = {
  screen: async (file) => void run('screencapture', ['-x', file]),
  async print(file, look) {
    run('osascript', [script('mac-dialogs.applescript'), 'wait-print'])
    await look?.()
    console.log(run('osascript', [script('mac-dialogs.applescript'), 'print', dirname(file), basename(file, '.pdf')]))
    await until('the printed file', 15, () => existsSync(file)).catch(() => {
      const say = (command, ...args) => (spawnSync(command, args, { encoding: 'utf8', timeout: 40_000 }).stdout ?? '').trim()
      console.log(`Not saved there. New PDFs: ${say('find', homedir(), '/private/tmp', '/private/var/folders', '-name', '*.pdf', '-mmin', '-3')}`)
      console.log(`Print jobs: ${say('lpstat', '-W', 'all', '-o')}`)
      const log = say('log', 'show', '--last', '2m', '--style', 'compact', '--predicate', 'process CONTAINS "WebUI Client" OR process CONTAINS "print"')
      console.log(`What the Mac noted: ${log.split('\n').filter((line) => /print|pdf|save|sandbox|deny|error/i.test(line)).slice(-60).join('\n')}`)
    })
  },
  async save(file, look) {
    run('osascript', [script('mac-dialogs.applescript'), 'wait-save'])
    await look?.()
    console.log(run('osascript', [script('mac-dialogs.applescript'), 'save', dirname(file), basename(file, '.pdf')]))
  }
}

const powershell = (...args) => run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script('windows-dialogs.ps1'), ...args])
const windows = {
  screen: async (file) => void powershell('screen', file),
  async print(file, look) {
    powershell('wait', 'print')
    await look?.()
    console.log(powershell('print', file))
  },
  async save(file, look) {
    powershell('wait', 'save')
    await look?.()
    console.log(powershell('save', file))
  }
}

export const dialogs = { linux, darwin: mac, win32: windows }[process.platform]
