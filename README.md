# WebUI Client

A Windows desktop app for [Open WebUI](https://github.com/open-webui/open-webui). It connects to an
Open WebUI server you already have and uses the models there. It does not contain or run a server.

## Install

Download one of these from the [latest release](https://github.com/Crash132/webui-client/releases/latest):

- `WebUI-Client-Setup-….exe` installs the app for your Windows account, with a Start menu entry
  and an uninstaller.
- `WebUI-Client-Portable-….exe` runs without installing. It starts more slowly because it unpacks
  itself each time.

The files are not code-signed, so Windows SmartScreen may warn you the first time. Choose
**More info**, then **Run anyway**.

## Updates

The installed app checks this repository's releases when it starts and every few hours. It downloads
a newer version in the background, and installs it when you choose **Restart** or close the app. You
can turn this off in Settings. Versions before 1.1.0 can't do this and have to be updated by hand.

The portable app can't replace itself, so it only tells you when a newer version is out.

## First use

1. Enter your server's address, for example `http://192.168.1.20:3000` or `https://chat.example.com`.
2. Sign in with your Open WebUI email and password, an LDAP account, an API key, or your browser
   (for servers that use single sign-on).

Chats are saved on the server, so they also appear on the Open WebUI web page. Settings and the
sign-in are kept in `%APPDATA%`, with the sign-in encrypted by Windows.

## Tools

On Open WebUI 0.14 or newer, the server runs the whole reply. The model can use its tools several
times in one reply, and the reply carries on if you switch chats or close the app. If a tool needs
your approval or has a question for you, the app shows it in the chat. Whether tools have to ask is
set on the Open WebUI web page, and the app follows that setting.

If web search is set up on the server, the model decides for itself when to look something up. The app
shows a **Search web** button instead where a search would otherwise run for every message, which is
on servers older than 0.14 and for models set to legacy tool calling, and where the server is set to
ask before searching. A model whose Web Search setting is off never searches.

- On servers older than 0.14, tools run once, before the model starts to answer. Upgrade the server
  to get the rest.
- With an API key, replies arrive in larger steps, tools can't ask you to confirm something while
  they run, and temporary chats have no tools or web search.

## Shortcuts

| Keys | Action |
| --- | --- |
| Ctrl+N | New chat |
| Ctrl+K | Search chats |
| Ctrl+B | Show or hide the sidebar |
| Ctrl+, | Settings |

## Not included

Folders, image generation, voice, comparing several models at once, terminals, and tools that need
the web page itself, such as ones that run code in the browser.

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

### Releasing a new version

Publish a release on GitHub with the version as its tag, such as `1.2.0`. The **Windows build**
workflow then builds that version, tests it (including updating itself), and attaches the files.
Installed apps update once that has finished. There is nothing to upload by hand.

If you leave the title or description blank, they are filled in with the version and the first line
of each commit since the last release. Anything you write yourself is kept.

### Code

- `src/main`: the window, tray, updates, stored settings, and all communication with the server
- `src/preload`: the bridge between the window and the main process
- `src/renderer`: the interface (React)
- `src/shared`: chat format, streaming, the server's reply events, and address handling, covered by `test/`
