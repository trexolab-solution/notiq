import { APP_VERSION } from "./app";

/**
 * "What's New" release note, shown once in the editor after the app updates to a
 * new version (see `lib/firstRun.ts` + the startup effect in `App.tsx`). It opens
 * as an in-memory Markdown *preview* tab, so keep two rendering constraints in mind:
 *   • Lead with a `#` heading — an unsaved note derives its tab title from the
 *     first line, so this keeps the title as "What's New in Notiq …".
 *   • Use absolute `https://` / `data:` image URLs only; relative paths can't
 *     resolve without a file on disk.
 *
 * Update this string for every release — keep it short and highlight-focused.
 */
export const WHATS_NEW = `# What's New in Notiq ${APP_VERSION}

Easier phone sharing, ZIP downloads, and better browser autofill.

## 📱 Phone Share

- Starting a share now opens one **Start sharing** window: folder, user name, password and HTTP or HTTPS.
- Pick several files or a folder in the phone's browser and they download as **one ZIP**.
- The sign-in stays filled in until Notiq closes.

## ⚠️ Check before you share

- **The QR code now contains the password by default.** Anyone who sees or photographs it can sign in. You can turn this off in Settings → WebDAV.
- **HTTP is not encrypted.** On a Wi-Fi you don't trust, choose HTTPS.

## 🌐 Browser autofill

- Card and address fields, and 2-step code fields, are found on more sites.
- Passkeys: a request can start Notiq when it isn't running, and a request the site cancels closes the prompt.
- Using the extension from its own folder? **Reload it** after this update.

## ✨ Also

- Notiq can be your **default text editor**: Settings → General → Files. Windows asks you to make the choice.
- The vault's password field keeps the focus after a wrong password.
- A login's passkey can be removed without opening Edit first.

---

*You can safely close this tab — it won't open again until the next update. See the full history on the [releases page](https://github.com/trexolab-solution/notiq/releases).*
`;
