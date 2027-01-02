# Yavlo, a desktop app for Open WebUI

Yavlo connects to an [Open WebUI](https://github.com/open-webui/open-webui) server you already have and uses the
models there, on Windows and Mac. It does not contain or run a server.

Yavlo is an independent project. It is not affiliated with, endorsed by or supported by Open WebUI.

It was called WebUI Client up to version 1.5.0. See [Updating from WebUI Client](#updating-from-webui-client).

## Install

### Windows

Download one of these from the [latest release](https://github.com/Crash132/yavlo/releases/latest):

- `Yavlo-Setup-….exe` installs the app for your Windows account, with a Start menu entry
  and an uninstaller.
- `Yavlo-Portable-….exe` runs without installing. It starts more slowly because it unpacks
  itself each time.

The files are not code-signed, so Windows SmartScreen may warn you the first time. Choose
**More info**, then **Run anyway**.

### Mac

The Mac app needs Apple Silicon (M1 or newer) and macOS 13 or newer. Download
`Yavlo-Mac-….dmg` from the [latest release](https://github.com/Crash132/yavlo/releases/latest),
open it, and drag Yavlo to Applications. The app is signed, and notarized by Apple, so macOS
doesn't block it.

If your server is on your own network, macOS asks whether Yavlo may find devices there. Choose **Allow**.

## Updates

The installed Windows app checks this repository's releases when it starts and every few hours. It downloads
a newer version in the background, and installs it when you choose **Restart** or close the app. You
can turn this off in Settings. Versions before 1.1.0 can't do this and have to be updated by hand.

The portable app can't replace itself, so it only tells you when a newer version is out.

The Mac app updates itself in the same way. It has to be in the Applications folder for that, and
offers to move itself there.

### Updating from WebUI Client

WebUI Client updates to Yavlo like to any other version. You stay signed in, your settings stay, and the
shortcuts, the Dock icon and opening at login change over to the new name. There is no second app to remove.

During that one update, the Dock on a Mac disappears for a moment and comes back, to load the new icon. On Windows,
an icon that you had pinned to the taskbar can turn into a blank page. Restarting the computer brings it back.

Some places keep the old name, because changing it would sign you out or break the update:

- the settings folder, `WebUI Client`, and the Mac's Keychain entry, `WebUI Client Safe Storage`
- on Windows, the folder that the app was installed in, and the label of an icon that you had pinned to the
  taskbar. Unpin it and pin it again to change that
- on a Mac, the app's process in Activity Monitor

Versions before 1.1.0 and the portable app can't update themselves. Download Yavlo and use it instead. It finds
your settings and sign-in by itself.

## First use

1. Enter your server's address, for example `http://192.168.1.20:3000` or `https://chat.example.com`.
2. Sign in with your Open WebUI email and password, an LDAP account, an API key, or your browser
   (for servers that use single sign-on).

If you leave out `http://` or `https://`, the app tries HTTPS first. For an address on your own network it then
falls back to HTTP, and the sign-in page says so.

Chats are saved on the server, so they also appear on the Open WebUI web page. Settings and the
sign-in are kept in `%APPDATA%\WebUI Client`, with the sign-in encrypted by Windows. On a Mac they are in
`~/Library/Application Support/WebUI Client`, with the sign-in encrypted by a key in your Keychain.

## Quick questions

Press **Alt+Shift+Space** in any app, or **⌥⇧Space** on a Mac, to open a small window on top of everything else. Type a
question, and the answer appears right there. Press the shortcut again or **Esc** to put the window away. It keeps its chat
for ten minutes, and after that it starts with a new one. The chats are saved like any other, and the arrows at the top
move one to the main window to go on there. If you start a new question while there is still an unsent message, that waits
for you in its chat in the main window.

The shortcut works while Yavlo is running. To have it always at hand, turn on the settings that open Yavlo when you sign
in to your computer and keep it running when you close the window. You can change the shortcut in Settings, or turn it off.
**Quick ask** in the menu of the tray or menu bar icon opens the same window, and so does starting Yavlo with `--quick-ask`
while it runs, for launchers and scripts.

## Pictures of your screen

With a model that can see pictures, there is a button for one of your screen next to the paperclip, in both windows.
Yavlo gets out of the way, and you drag a box around the part you want. Click for the whole screen, or press **Esc** to
cancel. The picture is attached to your message. It stays on your computer until you send that, and if you take it out
before, it never goes anywhere. Files and pictures that you attach or paste are uploaded to your server as you add them.

On a Mac you can also press **Space** to take a single window. macOS asks for permission first: allow Yavlo under
**System Settings** → **Privacy & Security** → **Screen & System Audio Recording**, then quit Yavlo and open it again.

The button goes by the Vision setting of the model on the server, which is on unless someone switched it off.

## Tools

On Open WebUI 0.14 or newer, the server runs the whole reply. The model can use its tools several
times in one reply, and the reply carries on if you switch chats or close the app. If a tool needs
your approval or has a question for you, the app shows it in the chat. Whether tools have to ask is
set on the Open WebUI web page, and the app follows that setting.

When a chat gets too long for the model, the server can sum up its older messages first, if that is switched on there.
The app says **Compacting context…** while that goes on.

What the model did on the way to its answer, such as thinking and using tools, is folded into one line. Click it
to see each step.

While a model works through a list of tasks, the list is above the message box, with what is done and what it is doing
now. Click it to fold it into one line. It goes away when the tasks or the reply are done.

The pages and files it read are behind one button under the reply, with the ones it cites first. A page that was
read more than once is listed once, with all its numbers.

If web search is set up on the server, the model decides for itself when to look something up. The app
shows a **Search web** button instead where a search would otherwise run for every message, which is
on servers older than 0.14 and for models set to legacy tool calling, and where the server is set to
ask before searching. A model whose Web Search setting is off never searches.

If the server can make images, and your account and the model are allowed to, the model decides for itself when to make
one. To stop a model from making images, switch off Image Generation in its settings on the server. With legacy tool
calling, the server would make an image for every message, so there the app shows an **Image** button instead. It is on
from the start only if the model's settings say so, and what you choose counts for that chat.

Videos, running code, filters and skills have no button: they follow the model's settings, and memory follows yours on
the web page. A video opens in your browser.

A model can also change a picture you send, if image editing is on in the server's settings. For that the app uploads
the picture to the server, like the web page. In temporary chats, and if your account may not upload files, the picture
goes inside the message instead: the model sees it, but can't pass it to its tools.

Right-click an image in a chat to save it as a file or copy it.

Before each message, the app asks the server which tools and settings count now, so a tool that was removed or switched
off isn't used again. If there is no answer within three seconds, the message goes without any of this, and the app says so.

Some tools need you to sign in to them. If a model can't use one because of that, the app says so above the message box.
**Sign in** opens your browser, where you have to be signed in to Open WebUI too. The app notices when you come back.
Messages you send before that go without the tool.

- On servers older than 0.14, tools run once, before the model starts to answer. Upgrade the server
  to get the rest, including images.
- Code runs only if the server does it itself. Its default, Pyodide, needs the web page.
- With an API key, replies arrive in larger steps, tools can't ask you to confirm something while
  they run, and temporary chats have no tools or web search.

## Artifacts

A model can save pages and small apps on the server, which Open WebUI calls artifacts. When a reply makes, changes
or opens one, it opens in a panel next to the chat. Drag the line between them to change its width. In a narrow
window the panel covers the chat, and **Back to chat** closes it. The reply keeps a card that opens it again. A chat
with artifacts also has a button for them at the top right, which shows how many there are and opens the only one, or
a list. **Artifacts** in the sidebar lists those of all chats. Choosing one there also opens the chat it is from. The
server doesn't save which chat that is, so the app looks through your chats from that time. It can't find one that was
archived or deleted, or that is someone else's.

To delete an artifact, point at it in that list and choose **Delete** in its menu. It is then gone from the server, for
everyone, along with what was saved in it. Only its owner or an administrator can do that. The chat it is from stays.

The panel can print an artifact, or save it as a PDF, without the app around it. A print button in the artifact
does the same. A dark artifact turns light while it prints.

Anyone who can edit an artifact decides what it does, so it runs shut off from the app. It can't get to your sign-in, your
chats or your files. When you click a link in it, the app shows you the address before your browser opens it.

An artifact can load only its own files. If it tries to connect to another site, a bar lists every site it wants, and
you can allow them or keep them blocked. A site you allow can receive whatever is in the page. Your choice counts for
that artifact, those sites and that version, so a changed artifact has to ask again. Some connections can't be
allowed: to your own computer or network, also through a public name that leads there, to your Open WebUI server, and
any without encryption. The same goes for all sites if the artifact has tools, or if your computer uses a proxy, where
the app can't check where a name leads. **Open in browser** shows the artifact on the web page, where none of this is
blocked.

An artifact can use tools only after you allow it. Tools that only read are then remembered for that artifact, as on
the web page, and any other tool asks every time. **Permissions** in the panel lists the sites and tools you decided
about, and takes them back.

Artifacts need Open WebUI 0.14.1 or newer. If a reply opens something else, such as a note or a canvas, the app
shows a link that opens it in your browser. That link is gone once you restart the app.

## Sections

The sidebar has your folders from the Open WebUI web page as sections, between the pinned chats and the rest.
Choose **+** to add one. To move a chat, drag it, or choose **Move to section…** in its menu. Pinned chats stay
under Pinned wherever they are.

Deleting a section keeps its chats, which go back to the others. The server does delete any tasks and memories
that belong to the folder, and the folders inside it. Folders inside other folders are shown, but can only be made
on the web page.

Sections need Open WebUI 0.14 or newer, because older servers can delete the chats along with the folder. They
don't show up if folders are turned off on the server or for your account.

## Code

**Code** in the sidebar has its own list of chats, with a coding agent that runs on a machine of your Open WebUI server.
Every new chat there is set up by itself: it works in `/home/user/workspace` with OpenCode and
`omlx/NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp`. You can pick another of the machine's models for a single chat. If the
machine or the model isn't available, the app says so and doesn't use another one. If the agent has to ask before it does
something, or has a question, that shows up in the chat.

Add the machine on the web page, under **Integrations** → **Machines**. If there are several, the app asks once which one
to use. The choice is saved on the server, so it counts on all your computers. A chat stays on the machine it was started on.

These chats are kept in a folder named **Code** on the server. The app doesn't show that folder, its chats or folders
inside it anywhere else, so if you already have a folder with this name, its chats move to the list in Code, along with
those in folders inside it. There are no temporary chats in Code, because agents only work in saved ones.

Code needs Open WebUI 0.14.3 or newer, with folders turned on.

## Switching models

The model you pick for a chat is saved with that chat right away, so your other computers and the web page use it too,
also if you don't send anything. If the server can't be reached, the app keeps your pick and tries again. If a chat's
model is gone or hidden, the app says so and waits for you to pick another. On some older servers, such as 0.9,
switching moves the chat to the top of the list.

## Your settings from the web page

The system prompt and the advanced parameters in your settings on the Open WebUI web page, such as temperature or stop
words, count in the app too, and so do the ones you set for a single chat there. If the same thing is set in several
places, the chat's own comes first, then the app's **Settings**, then your settings on the web page. The app never
changes them. In a system prompt, `{{USER_LOCATION}}` always becomes "Unknown".

## Model controls

Some models come with controls, such as how long to think, that are set up on the Open WebUI web page. The app
shows them next to the message box. What you choose is saved on the server for each model, so the web page uses
it too. **Default** goes back to the model's own setting.

## Shortcuts

| Windows | Mac | Action |
| --- | --- | --- |
| Ctrl+N | ⌘N | New chat |
| Ctrl+K | ⌘K | Search chats |
| Ctrl+F | ⌘F | Find in the chat you have open |
| Ctrl+B | ⌘B | Show or hide the sidebar |
| Ctrl+, | ⌘, | Settings |
| Alt+Shift+Space | ⌥⇧Space | Quick question, from any app |

While you search in a chat, Enter goes to the next place and Shift+Enter to the one before. Text that is folded, such as
the steps before an answer, is only found while it is open.

On a Mac, closing the window leaves the app running. Click its Dock icon or the menu bar icon to get the
window back, or press ⌘Q to quit.

**Known issue:** for about half a second while the window goes into or out of full screen, macOS doesn't pass
shortcuts such as ⌘W and ⌘Q on to the app. Press them again once the window has stopped moving.

## Not included

Voice, comparing several models at once, terminals, and tools that need
the web page itself, such as ones that run code in the browser.

## Development

Needs Node.js 22.18 or newer.

```bash
npm install
npm run dev        # run the app from source
npm run typecheck
npm test
npm run dist       # build the installers into dist/
```

On Windows and Linux, `npm run dist` builds the Windows installer and portable exe (Wine is not needed). On a Mac
it builds the `.dmg` and `.zip`, without a certificate.

### Releasing a new version

Publish a release on GitHub with the version as its tag, such as `1.2.0`. The **Build**
workflow then builds that version, tests it (including updating itself), and attaches the files.
Installed apps update once that has finished. There is nothing to upload by hand.

If you leave the title or description blank, they are filled in with the version and the first line
of each commit since the last release. Anything you write yourself is kept.

Nothing is attached until both Windows and Mac have passed. The Mac app is signed with a certificate that runs out
after a year. [docs/mac-signing.md](docs/mac-signing.md) has the steps to replace it.

### Code

- `src/main`: the windows, menus, tray, updates, stored settings, and all communication with the server
- `src/preload`: the bridges between the windows and the main process
- `src/renderer`: the interface (React)
- `src/shared`: chat format, streaming, the server's reply events, and address handling, covered by `test/`
- `ios`: an iPhone app around the same interface, with [a README of its own](ios/README.md)
