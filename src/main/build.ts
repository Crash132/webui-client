import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const isMac = process.platform === 'darwin'

/**
 * How this Mac app was signed, written into it by scripts/dist.cjs: "developer-id" for releases, and
 * "adhoc-…" with a different ending for every test build. Empty on Windows.
 */
export const signedAs: string = isMac && app.isPackaged
  ? JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')).signedAs ?? ''
  : ''

/** Without a certificate macOS can't tell that two builds are the same app, so this one can't be updated. */
export const isTestBuild = signedAs.startsWith('adhoc')
