// Builds the Windows installer and portable exe.
//
// To make an uninstaller, electron-builder runs a small Windows program. On Linux and macOS that
// needs a working Wine. electron-builder also has a reader that extracts the uninstaller without
// running anything, so off Windows this script uses that instead.
const path = require('node:path')
const { build, Platform, Arch } = require('electron-builder')

if (process.platform !== 'win32') {
  const lib = path.join(path.dirname(require.resolve('app-builder-lib/package.json')), 'out')
  const { WineVmManager } = require(path.join(lib, 'vm/WineVm.js'))
  const { UninstallerReader } = require(path.join(lib, 'targets/nsis/nsisUtil.js'))
  const runInWine = WineVmManager.prototype.exec
  WineVmManager.prototype.exec = function (file, args, ...rest) {
    if (!/-Setup-.*\.exe$/.test(file) || args.length) return runInWine.call(this, file, args, ...rest)
    const uninstaller = path.join(path.dirname(file), `${path.basename(file, 'exe')}__uninstaller.exe`)
    return UninstallerReader.exec(file, uninstaller)
  }
}

// "--next <version>" builds only an installer, uncompressed and with that version, into dist-next/.
// The update test uses it as the newer version.
const next = process.argv[2] === '--next' ? process.argv[3] : null
build({
  targets: Platform.WINDOWS.createTarget(next ? 'nsis' : undefined, Arch.x64),
  publish: 'never',
  ...(next && { config: { extraMetadata: { version: next }, compression: 'store', directories: { output: 'dist-next' } } })
}).catch((error) => {
  console.error(error)
  process.exit(1)
})
