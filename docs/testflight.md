# Putting the iPhone app on TestFlight

Once this is set up, one click on GitHub builds the app, signs it and uploads it. Setting it up takes about ten minutes:
you make an API key and save three secrets. It needs an app in App Store Connect with the bundle ID `app.yavlo.ios`. You
don't need a certificate or a provisioning profile, because Apple keeps those for you.

Never put the key in the repository, in an issue or in a chat.

## 1. Make the API key

1. Open <https://appstoreconnect.apple.com/access/integrations/api>. It is also under **Users and Access** →
   **Integrations** → **App Store Connect API**.
2. Stay on **Team Keys**, and choose **Generate API Key** (or **+**). Name it `Yavlo TestFlight` and give it the
   **Admin** role. Apple only signs an app for TestFlight this way when the key has that role, so the key from
   [mac-signing.md](mac-signing.md) isn't enough.
3. Download the key, a file named `AuthKey_….p8`. Apple lets you download it **only once**.
4. Keep the page open. You need the **Key ID** beside the key, and the **Issuer ID** above the list.

## 2. Save it on GitHub

1. Open [the repository's environments](https://github.com/Crash132/yavlo/settings/environments) and make a
   **New environment**. The name has to be exactly `testflight`.
2. Before adding any secrets, set who can use them. Under **Deployment branches and tags**, choose
   **Selected branches and tags** and add one rule: ref type **Branch**, name pattern `main`. An Admin key can change
   nearly everything in your App Store Connect account, so nothing else should get near it.
3. Under **Environment secrets**, add these three:

   | Name | Value |
   | --- | --- |
   | `APPLE_API_KEY_P8` | everything in `AuthKey_….p8`, with the BEGIN and END lines |
   | `APPLE_API_KEY_ID` | the Key ID |
   | `APPLE_API_ISSUER_ID` | the Issuer ID |

4. Move the `.p8` file to a password manager.

## 3. Upload a build

1. Open [the TestFlight workflow](https://github.com/Crash132/yavlo/actions/workflows/testflight.yml) and choose
   **Run workflow**. It is there once the workflow is on `main`.
2. It takes about ten minutes. Apple then checks the build, which can take a while longer, and lists it under
   **TestFlight** in App Store Connect. If Apple finds something wrong with it, it writes you an email.
3. If your group of testers doesn't get new builds automatically, open the group and add the build with **+**.
4. On the iPhone, get [TestFlight](https://apps.apple.com/app/testflight/id899247664) and sign in with the Apple Account
   that was invited.

A build runs for 90 days. Its number is the number of the workflow's run. The version is `MARKETING_VERSION` in
`ios/Yavlo.xcodeproj`.

## Without GitHub

A Mac with Xcode 27 can do the same:

```bash
npm ci
npx vite build ios/web
open ios/Yavlo.xcodeproj
```

1. Select the project, then the target **Yavlo**, and choose your team under **Signing & Capabilities**.
2. Choose **Any iOS Device** next to the name of the app at the top, then **Product** → **Archive**.
3. In the window that opens, choose **Distribute App** → **App Store Connect**.

## When something goes wrong

- **Missing secrets**: some of the three are missing or have another name. The error says which.
- **App Store Connect doesn't accept the key**: the Key ID or the Issuer ID is wrong, or the key was revoked.
- **The key may not do this**, **"Cloud signing permission error"**, **"No Accounts with App Store Connect Access"** or
  **"No profiles for 'app.yavlo.ios' were found"**: most likely the key doesn't have the Admin role. Make a new one that
  has it, and replace the first two secrets.
- **"No suitable application records were found"**: App Store Connect has no iOS app with the bundle ID `app.yavlo.ios`.
- **"The bundle version must be higher than the previously uploaded version"**: run the workflow again. Every run has a
  higher number than the one before.
- **"Your team has no devices from which to generate a provisioning profile"**, in Xcode: connect an iPhone to the Mac
  once and choose it next to the name of the app. Xcode then adds it to your account.
- **"Sandbox: rsync … deny"**, in Xcode: **User Script Sandboxing** is on. Xcode can turn it on when you let it update the
  project to recommended settings. Set it back to **No** in the project's **Build Settings**.
- **"A required agreement is missing or has expired"**: sign in at <https://developer.apple.com/account> and accept the
  new agreement.
- **A key may have leaked**: revoke it on the page where you made it, and make a new one.
