# Yavlo for iPhone

Work in progress. It builds and runs, but you can't chat with it yet; see [Steps](#steps).

## How it fits together

The iPhone app shows the same interface as the desktop app, from `src/renderer`, in a web view. The interface only
reaches the outside through `window.app` (`AppBridge` in `src/shared/types.ts`). On the desktop, Electron answers those
calls. Here, Swift does.

| | Desktop | iPhone |
| --- | --- | --- |
| Interface and chat logic | `src/renderer`, `src/shared` | the same files |
| `window.app` | `src/preload/index.ts` | `ios/web/bridge.ts` |
| Who answers it | `src/main/index.ts` | `ios/Yavlo/Bridge.swift` |
| Server, sign-in | `src/main/client.ts` | `Client.swift`, `Wire.swift` |
| What is kept | `src/main/store.ts` | `Store.swift` (the sign-in is in the Keychain) |

Two rules keep this small:

- **Swift keeps the secrets and moves the bytes.** Tokens never get to the page. What the server's answers mean is
  worked out in `bridge.ts`, wherever `src/shared` already has the code for it.
- **The desktop app doesn't know about any of this.** Nothing in `src/` imports from `ios/`. Changes to the interface
  that only a phone needs still go in `src/renderer`, because both apps use it.

If the desktop app gets a new call in `AppBridge`, `npx tsc -p ios/web` fails until `bridge.ts` has it too. That only
turns the **iPhone** workflow red, not the desktop app's **Build**.

It needs iOS 18, which runs on every iPhone that iOS 17 does.

## Working on it

On a Mac with Xcode 26 and Node.js, at the top of the repository:

```bash
npm ci
npx vite build ios/web     # again after each change to the interface
open ios/Yavlo.xcodeproj
```

Then pick a simulator and press Run. For your own iPhone, choose your team under **Signing & Capabilities** first.

Without a Mac, push a branch. The **iPhone** workflow builds the app, tests it in a simulator, and keeps pictures of the
screen under **Artifacts**.

`ios/YavloTests` tests the Swift code against a small server of its own. `ios/YavloUITests` uses the app like a person
would, and is skipped without a server to sign in to:

```bash
node ios/test/server.mjs   # prints its address
TEST_RUNNER_YAVLO_SERVER=http://127.0.0.1:12345 xcodebuild test -project ios/Yavlo.xcodeproj -scheme Yavlo \
  -destination 'platform=iOS Simulator,name=iPhone 17'
```

## Steps

`bridge.ts` lists what is missing under the same numbers.

1. **Groundwork: done.** Connecting, signing in with a password, LDAP, an API key or a two-step code, staying signed in,
   renewing the sign-in, settings, and everything that is a plain request, such as the list of chats and opening one.
2. **Replies.** Two ways, as on the desktop:
   - streaming `/api/chat/completions`, for older servers and API keys. Swift passes the text on, and the page reads it
     with `src/shared/sse.ts`.
   - the live connection for Open WebUI 0.14 and newer, as in `src/main/live.ts`. It is Socket.IO, of which this needs
     little: connecting, `events` with answers, `user-join`, `heartbeat`. That is small enough to write in Swift, without a library.
   - iOS cuts both off when the app goes to the background, so it has to reconnect and catch up when it comes back.
   - `client.ts` makes sure that a message is never sent twice when a connection breaks. Find out whether iOS
     repeats requests by itself too.
3. **The other ways to connect.** Trusting a certificate that someone made themselves, and signing in with the browser
   (`ASWebAuthenticationSession`). The desktop app gets the answer at a `http://127.0.0.1` address. Check whether the
   server also takes an address of the app's own, such as `yavlo://`.
4. **Files and notifications.** Uploading (also from Photos and the camera), saving through the share sheet, and a menu for images.
   A notification can only come while the app still runs. Later than that it would take a push server, which is not planned.
5. **Made for a phone.** In `src/renderer`, so the desktop app's tests count here too:
   - `lib/platform.ts` takes an iPhone for a Mac. Settings then show the menu bar, login, shortcuts and updates, and the
     message box offers pictures of the screen. All of that has to go.
   - the strips above and below the page are plain, where the sidebar should go on
   - everything that only shows up when the mouse is over it, right-clicks, and dragging chats to sections
6. **Artifacts.** In a web view of their own, which at first loads nothing but the artifact's own files. Allowing other sites
   needs a prototype: of the three barriers in `src/main/artifact.ts`, two are Chromium's. The third, the gate, should
   be possible with `WKWebsiteDataStore.proxyConfigurations`. Without an answer for WebRTC and for looking up names, leave it out.
7. **TestFlight.** An App ID, a certificate and an App Store Connect key in the `apple-signing` environment, and a workflow that
   uploads a build. The bundle ID is `app.yavlo.ios` in the project. It can't change after the first upload.
   The iPhone app has a version of its own, and no GitHub releases: the desktop app takes the latest one for an update to itself.
