# Yavlo for iPhone

The desktop app on an iPhone: the same chats, models, tools, artifacts and Code, from the same Open WebUI server. It needs
iOS 18.4, which runs on every iPhone that iOS 17 does. [docs/testflight.md](../docs/testflight.md) says how a build gets to
TestFlight.

## What is different

- **Leaving the app.** iOS stops an app about half a minute after it leaves the screen. Open WebUI 0.14 and newer finishes
  a reply by itself, and the app catches up when it comes back. A reply from an older server, or one that was asked for
  with an API key, ends there, with what had come in until then. If iOS needs the room, it ends the app altogether. The
  next start then goes on in the same chat, with what was written there.
- **Notifications** only come for replies that end within that half minute. Later than that it would take a push server,
  which is not planned. iOS asks whether they are wanted the first time that there was something to say.
- **Your own network.** When the app looks for a server there for the first time, iOS asks whether it may. Choose
  **Allow**. Later on, that is in Settings → Privacy & Security → Local Network.
- **Artifacts** have no 3D graphics and no sound. On iOS, only WebKit's Lockdown Mode keeps a page from making calls, which
  could carry something off without any request, and it takes those along. **Open in browser** in an artifact's menu shows
  it with everything.
- **Pulling things.** A finger pulls the list of chats in from the side, an artifact away from the left edge, and whatever
  came up from below back down.
- **Left to computers**: the window for quick questions, keyboard shortcuts, pictures of the screen, and updating itself.
  Chats get to another section through their menu instead of by dragging.

## How it fits together

The iPhone app shows the same interface as the desktop app, from `src/renderer`, in a web view. The interface only
reaches the outside through `window.app` (`AppBridge` in `src/shared/types.ts`). On the desktop, Electron answers those
calls. Here, Swift does.

| | Desktop | iPhone |
| --- | --- | --- |
| Interface and chat logic | `src/renderer`, `src/shared` | the same files, and `ios/web/phone.css` on top |
| `window.app` | `src/preload/index.ts` | `ios/web/bridge.ts` |
| Who answers it | `src/main/index.ts` | `ios/Yavlo/Bridge.swift` |
| Server, sign-in | `src/main/client.ts` | `Client.swift`, `Wire.swift`, `SignInPages.swift` |
| Live connection | `src/main/live.ts` | `Live.swift` |
| Artifacts | `src/main/artifact.ts`, `gate.ts` | `Artifact.swift`, `Gate.swift`, `ios/web/artifacts.ts` |
| What is kept | `src/main/store.ts` | `Store.swift` (the sign-in is in the Keychain) |

Two rules keep this small:

- **Swift keeps the secrets and moves the bytes.** Tokens never get to the page. What the server's answers mean is
  worked out in `ios/web`, wherever `src/shared` already has the code for it.
- **The desktop app doesn't know about any of this.** Nothing in `src/` imports from `ios/`. Changes to the interface
  that only a phone needs still go in `src/renderer`, because both apps use it. There, `isPhone` tells them apart.

If the desktop app gets a new call in `AppBridge`, `npx tsc -p ios/web` fails until `bridge.ts` has it too. That only
turns the **iPhone** workflow red, not the desktop app's **Build**.

The iPhone app has a version of its own, and no GitHub releases: the desktop app takes the latest one for an update to
itself.

## Working on it

On a Mac with Xcode 27 and Node.js, at the top of the repository:

```bash
npm ci
npx vite build ios/web     # again after each change to the interface
open ios/Yavlo.xcodeproj
```

Then pick a simulator and press Run. For your own iPhone, choose your team under **Signing & Capabilities** first.

Without a Mac, push a branch. The **iPhone** workflow builds the app, tests it in a simulator, and keeps pictures of the
screen under **Artifacts**. `ios/.xcode-version` says which Xcode it does that with. The upload to TestFlight uses the
same one.

There are four kinds of tests:

- `test/phone.test.ts`, with the desktop app's: what the interface does differently on a phone.
- `ios/test`: the TypeScript that only the iPhone app has. `node --test ios/test/*.test.ts` runs it, without a Mac.
- `ios/YavloTests`: the Swift code, against a small server of its own.
- `ios/YavloUITests`: uses the app like a person would. Without servers to sign in to, these are skipped:

```bash
npm ci --prefix ios/test
node ios/test/server.mjs   # prints a line with their addresses, and goes on until you stop it
TEST_RUNNER_YAVLO_SERVERS='that line' xcodebuild test -project ios/Yavlo.xcodeproj -scheme Yavlo \
  -destination 'platform=iOS Simulator,name=iPhone 17'
```
