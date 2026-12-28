# WebUI Client

A Windows desktop app for [Open WebUI](https://github.com/open-webui/open-webui). It connects to an
Open WebUI server you already have and uses the models there. It does not contain or run a server.

## Install

GitHub builds the app files on Windows after each change. Open the latest finished
[Windows build](https://github.com/Crash132/webui-client/actions/workflows/windows.yml), download one
of these under **Artifacts**, and unzip it:

- `WebUI-Client-Setup-1.0.1.exe` installs the app for your Windows account, with a Start menu entry
  and an uninstaller.
- `WebUI-Client-Portable-1.0.1.exe` runs without installing. It starts more slowly because it unpacks
  itself each time.

The files are not code-signed, so Windows SmartScreen may warn you the first time. Choose
**More info**, then **Run anyway**.

## First use

1. Enter your server's address, for example `http://192.168.1.20:3000` or `https://chat.example.com`.
2. Sign in with your Open WebUI email and password, an LDAP account, an API key, or your browser
   (for servers that use single sign-on).

Chats are saved on the server, so they also appear on the Open WebUI web page. Settings and the
sign-in are kept in `%APPDATA%`, with the sign-in encrypted by Windows.

## Shortcuts

| Keys | Action |
| --- | --- |
| Ctrl+N | New chat |
| Ctrl+K | Search chats |
| Ctrl+B | Show or hide the sidebar |
| Ctrl+, | Settings |

## Not included

Folders, image generation, voice, comparing several models at once, tools that ask for approval or
run a terminal, and automatic updates of the app.

## Development

Needs Node.js 22.18 or newer.

```bash
npm install
npm run dev        # run the app from source
npm run typecheck
npm test
npm run dist       # build the installer and portable exe into dist/
```

`npm run dist` works on Windows and on Linux (Wine is not needed).

- `src/main`: the window, tray, stored settings, and all communication with the server
- `src/preload`: the bridge between the window and the main process
- `src/renderer`: the interface (React)
- `src/shared`: chat format, streaming, and address handling, covered by `test/`
