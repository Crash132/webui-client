// Builds the installers: on a Mac the dmg and zip, anywhere else the Windows installer and portable exe.
//
//   --next <version>  Builds only what the update test needs, uncompressed and with that version, into dist-next/.
//   --out <folder>    Builds into another folder than dist/.
//   --signing <how>   Mac only:
//     adhoc           Without a certificate, which is the default. Runs, but can't be updated.
//     throwaway       With the certificate from scripts/throwaway-certificate.sh, to test updating.
//     developer-id    For release: signed, notarized and stapled. Reads CSC_LINK, CSC_KEY_PASSWORD,
//                     APPLE_API_KEY (a file), APPLE_API_KEY_ID and APPLE_API_ISSUER.
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const { parseArgs } = require('node:util')
const { build, Platform, Arch } = require('electron-builder')

const { next, out, signing } = parseArgs({
  options: { next: { type: 'string' }, out: { type: 'string' }, signing: { type: 'string', default: 'adhoc' } }
}).values

const config = {
  directories: { output: out ?? (next ? 'dist-next' : 'dist') },
  ...(next && { extraMetadata: { version: next }, compression: 'store' })
}

async function buildForWindows() {
  // To make an uninstaller, electron-builder runs a small Windows program. On Linux that needs a
  // working Wine. electron-builder also has a reader that extracts the uninstaller without running
  // anything, so off Windows this script uses that instead.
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
  await build({ targets: Platform.WINDOWS.createTarget(next ? 'nsis' : undefined, Arch.x64), publish: 'never', config })
}

async function buildForMac() {
  if (!['adhoc', 'throwaway', 'developer-id'].includes(signing)) throw new Error(`Unknown --signing ${signing}`)
  const adhoc = signing === 'adhoc'
  const release = signing === 'developer-id'
  const needed = adhoc ? [] : ['CSC_LINK', 'CSC_KEY_PASSWORD', ...(release ? ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'] : [])]
  const missing = needed.filter((name) => !process.env[name])
  if (missing.length) throw new Error(`--signing ${signing} needs ${missing.join(', ')}`)
  // electron-builder doesn't sign at all in a pull request's build, and an Apple Silicon Mac won't run an app
  // without any signature. Those builds never get the real certificate, so let it sign without one.
  if (!release) process.env.CSC_FOR_PULL_REQUEST = 'true'

  const notarize = release && !next // The update test's build never leaves the machine it's made on.
  const files = await build({
    targets: Platform.MAC.createTarget(next ? 'zip' : undefined, Arch.arm64),
    publish: 'never',
    config: {
      ...config,
      // src/main/build.ts reads this. Every ad-hoc build counts as a different app to macOS.
      extraMetadata: { ...config.extraMetadata, signedAs: adhoc ? `adhoc-${randomUUID()}` : signing },
      forceCodeSigning: !adhoc,
      mac: {
        notarize,
        // The hardened runtime only loads code from the app's own team, and there is no team without a certificate.
        ...(adhoc && { identity: '-', hardenedRuntime: false }),
        ...(signing === 'throwaway' && {
          entitlements: 'build/entitlements.throwaway.plist', entitlementsInherit: 'build/entitlements.throwaway.plist'
        })
      },
      dmg: { sign: !adhoc }
    }
  })
  if (!notarize) return
  // electron-builder has notarized the app itself, but not the disk image around it.
  const { notarize: submit } = require(require.resolve('@electron/notarize', { paths: [require.resolve('app-builder-lib')] }))
  for (const file of files.filter((name) => name.endsWith('.dmg'))) {
    console.log(`Notarizing ${file}`)
    await submit({
      appPath: file,
      appleApiKey: process.env.APPLE_API_KEY, appleApiKeyId: process.env.APPLE_API_KEY_ID, appleApiIssuer: process.env.APPLE_API_ISSUER
    })
  }
}

(process.platform === 'darwin' ? buildForMac() : buildForWindows()).catch((error) => {
  console.error(error)
  process.exit(1)
})
