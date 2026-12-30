/**
 * Points the Dock's icon for an app at the app's new place, in the Dock's settings as `defaults export` writes them.
 * Returns them unchanged if the app isn't in the Dock. `from` and `to` are paths that end in .app.
 */
export function moveInDock(settings: string, from: string, to: string): string {
  const url = (path: string): string => `<string>file://${encodeURI(path)}/</string>`
  const label = (path: string): string => `<string>${path.slice(path.lastIndexOf('/') + 1, -'.app'.length)}</string>`
  // Every icon has one of these keys, and everything that matters comes after it.
  const moved = settings.split(/(?=<key>tile-data<\/key>)/).map((tile) => !tile.includes(url(from)) ? tile : tile
    .replace(url(from), url(to))
    .replace(new RegExp(`(<key>file-label</key>\\s*)${label(from)}`), `$1${label(to)}`)
    // A bookmark to the old place, which goes before the address. The Dock makes a new one.
    .replace(/<key>book<\/key>\s*<data>[^<]*<\/data>\s*/, '')
  ).join('')
  if (moved === settings) return settings
  // If the app was already open from its new place, it's also there as a recent one. It should only be there once.
  return moved.replace(/(?<=<key>recent-apps<\/key>\n\t<array>\n)[^]*?(?=\t<\/array>)/, (tiles, start: number) => {
    let found = moved.slice(0, start).includes(url(to)) // The icons that stay in the Dock come before the recent ones.
    return tiles.replace(/\t\t<dict>\n[^]*?\n\t\t<\/dict>\n/g, (tile) => {
      if (!tile.includes(url(to))) return tile
      if (found) return ''
      found = true
      return tile
    })
  })
}
