# Turning on the signed Mac app

Do this once Apple has approved your Developer Program membership. It takes about half an hour, and nothing
in the code has to change. You make a certificate and an API key, and save five secrets on GitHub. Without
them, releases are Windows only. With only some of them, a release stops with an error and gets no files at
all, so don't publish one halfway through step 3.

Never put any of these files in the repository, in an issue or in a chat.

The commands work in Terminal on a Mac and in **Git Bash** on Windows (it comes with
[Git for Windows](https://gitforwindows.org)).

## 1. Make the certificate

You need to be the **Account Holder** of the membership. If you enrolled by yourself, you are.

1. Make a private key and a request for a certificate:

   ```bash
   mkdir -p ~/mac-signing && cd ~/mac-signing
   ```

   ```bash
   openssl genrsa -out mac.key 2048
   ```

   ```bash
   MSYS_NO_PATHCONV=1 openssl req -new -key mac.key -out mac.csr -subj "/CN=WebUI Client"
   ```

2. Open <https://developer.apple.com/account/resources/certificates/add>. Choose **Developer ID Application**
   (not Installer), then **Continue**.
3. If it asks for an intermediary or profile type, choose **G2 Sub-CA**. The older one stops working on
   1 February 2027.
4. Choose the file `mac.csr` from the `mac-signing` folder in your home folder. Continue, then **Download**. Save the
   file in that same folder, as `developerID_application.cer`.
5. Put the key, your certificate and Apple's own certificate together in one file with a password:

   ```bash
   openssl x509 -inform DER -in developerID_application.cer -out mac.pem
   ```

   ```bash
   curl -fsSO https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer
   ```

   ```bash
   openssl x509 -inform DER -in DeveloperIDG2CA.cer -out apple.pem
   ```

   ```bash
   openssl rand -hex 24 | tr -d '\n' > password.txt
   ```

   ```bash
   openssl pkcs12 -export -inkey mac.key -in mac.pem -certfile apple.pem -out mac.p12 -passout file:password.txt -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1
   ```

   ```bash
   base64 < mac.p12 | tr -d '\n' > certificate.txt
   ```

## 2. Make the API key

This is what lets GitHub send the app to Apple to be notarized.

1. Open <https://appstoreconnect.apple.com/access/integrations/api>. It is also under **Users and Access** →
   **Integrations** → **App Store Connect API**.
2. Stay on **Team Keys**; individual keys can't notarize. The first time, choose **Request Access** and accept.
3. Choose **Generate API Key** (or **+**). Name it `WebUI Client GitHub` and give it the **Developer** role.
4. Download the key, a file named `AuthKey_….p8`. Apple lets you download it **only once**.
5. Keep the page open. You need the **Key ID** beside the key, and the **Issuer ID** above the list.

## 3. Save them on GitHub

1. Open [the repository's environments](https://github.com/Crash132/webui-client/settings/environments), which is
   under **Settings** → **Environments**. Open `apple-signing`, or make it with **New environment** if it isn't
   there. The name has to be exactly that.
2. Before adding any secrets, set who can use them. Under **Deployment branches and tags**, choose
   **Selected branches and tags** and add two rules:
   - ref type **Branch**, name pattern `main`
   - ref type **Tag**, name pattern `*`

   Without the second rule releases fail, the Windows ones too.
3. Under **Environment secrets**, add these five. Open the files in a text editor to copy what is in them.

   | Name | Value |
   | --- | --- |
   | `MAC_CERTIFICATE_P12_BASE64` | everything in `certificate.txt` (one very long line) |
   | `MAC_CERTIFICATE_PASSWORD` | what is in `password.txt` |
   | `APPLE_API_KEY_P8` | everything in `AuthKey_….p8`, with the BEGIN and END lines |
   | `APPLE_API_KEY_ID` | the Key ID |
   | `APPLE_API_ISSUER_ID` | the Issuer ID |

   Add them here, not under "Secrets and variables". Only this environment keeps them away from other branches.

## 4. Try it

1. Open [the Build workflow](https://github.com/Crash132/webui-client/actions/workflows/build.yml), choose
   **Run workflow**, and leave the branch on `main`. This publishes nothing.
2. When it is done, the **mac** job should have run the step **Build, sign, notarize and staple**, and
   `WebUI-Client-Mac` should be under **Artifacts**. Try it on a Mac: it should open without a warning.
3. Publish a release as usual. It now gets the Mac files too, after both platforms pass every check.
4. Move `mac.p12`, `password.txt` and the `.p8` file to a password manager, and delete the `mac-signing` folder.

## When something goes wrong

- **Missing secrets**: some of the five are missing or have another name. The error says which.
- **"A required agreement is missing or has expired"**: sign in at <https://developer.apple.com/account> and
  accept the new agreement, then choose **Re-run failed jobs**.
- **The mac job is cancelled before it has done anything**: GitHub had no Mac free. Choose **Re-run failed jobs**.
- **Notarizing takes too long**: Apple can take hours for a new account's first few. Choose **Re-run failed jobs** later.
- **The certificate has run out**: G2 certificates last one year. Repeat step 1 and replace the first two
  secrets. Copies that are already installed keep working and updating.
- **A key may have leaked**: revoke it on the page where you made it, and make a new one.
