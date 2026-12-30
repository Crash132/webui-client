// Temporary: writes a taskbar shortcut the way the app does.
const { app, shell } = require('electron')
const { copyFileSync } = require('node:fs')
const [link, exe, way] = process.argv.slice(-3)
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const write = (more) => console.log(way, shell.writeShortcutLink(link, 'update', { target: exe, icon: exe, iconIndex: 0, ...more }))
void app.whenReady().then(async () => {
  if (way === 'same') write({ description: 'Yavlo' })
  if (way === 'twice') { write({ description: 'Yavlo 1' }); await wait(2000); write({ description: 'Yavlo' }) }
  if (way === 'other-icon') { write({ icon: `${process.env.SystemRoot}\\System32\\notepad.exe` }); await wait(1500); write({ description: 'Yavlo' }) }
  if (way === 'replace') console.log(way, shell.writeShortcutLink(link, 'replace', { target: exe, icon: exe, iconIndex: 0, description: 'Yavlo', appUserModelId: 'com.webuiclient.app' }))
  if (way === 'ico') { copyFileSync('icon.ico', `${exe}.ico`); write({ icon: `${exe}.ico`, description: 'Yavlo' }) }
  await wait(500)
  app.exit()
})
