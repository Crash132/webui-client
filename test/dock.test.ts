import assert from 'node:assert/strict'
import { test } from 'node:test'
import { moveInDock } from '../src/shared/dock.ts'

const OLD = '/Applications/WebUI Client.app'
const NEW = '/Applications/Yavlo.app'

const tile = (url: string, label: string, book: string): string => `		<dict>
			<key>GUID</key>
			<integer>123</integer>
			<key>tile-data</key>
			<dict>
				<key>book</key>
				<data>
				${book}
				</data>
				<key>bundle-identifier</key>
				<string>com.example</string>
				<key>file-data</key>
				<dict>
					<key>_CFURLString</key>
					<string>${url}</string>
					<key>_CFURLStringType</key>
					<integer>15</integer>
				</dict>
				<key>file-label</key>
				<string>${label}</string>
			</dict>
			<key>tile-type</key>
			<string>file-tile</string>
		</dict>
`
const mail = tile('file:///System/Applications/Mail.app/', 'Mail', 'bWFpbA==')
const old = tile('file:///Applications/WebUI%20Client.app/', 'WebUI Client', 'b2xk')
const current = tile('file:///Applications/Yavlo.app/', 'Yavlo', 'bmV3')
const settings = (tiles: string[], recent: string[] = []): string => `<plist version="1.0">
<dict>
	<key>autohide</key>
	<true/>
	<key>persistent-apps</key>
	<array>
${tiles.join('')}	</array>
	<key>recent-apps</key>
	<array>
${recent.join('')}	</array>
	<key>tilesize</key>
	<integer>48</integer>
</dict>
</plist>
`

test('points the Dock icon to the new place and leaves the others alone', () => {
  const moved = moveInDock(settings([mail, old, mail]), OLD, NEW)
  const expected = tile('file:///Applications/Yavlo.app/', 'Yavlo', 'BOOK').replace(/\t*<key>book<\/key>\s*<data>\s*BOOK\s*<\/data>\n/, '')
  assert.equal(moved.replace(/\s+/g, ' '), settings([mail, expected, mail]).replace(/\s+/g, ' '))
})

test('changes nothing if the app is not in the Dock', () => {
  const before = settings([mail, tile('file:///Users/someone/WebUI%20Client.app/', 'WebUI Client', 'b2xk')])
  assert.equal(moveInDock(before, OLD, NEW), before)
})

test('leaves one icon if the app was already open from its new place', () => {
  const icons = (dock: string): string[] => [...dock.matchAll(/<string>file:.*\/(.*)\.app\/|<key>(recent-apps)/g)].map((match) => match[1] ?? match[2])
  assert.deepEqual(icons(moveInDock(settings([mail, old], [current, mail]), OLD, NEW)), ['Mail', 'Yavlo', 'recent-apps', 'Mail'])
  assert.deepEqual(icons(moveInDock(settings([mail], [old, mail, current]), OLD, NEW)), ['Mail', 'recent-apps', 'Yavlo', 'Mail'])
  assert.deepEqual(icons(moveInDock(settings([current], [old]), OLD, NEW)), ['Yavlo', 'recent-apps'])
})
