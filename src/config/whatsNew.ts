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

New kinds of vault items, and safer SSH sessions.

## ⚠️ Using Vault Sync? Update every PC first

- Update Notiq on **all your PCs** before you add the new kinds of items. An older Notiq shows them as plain text, **with passwords and recovery phrases visible**.

## 🗂️ New vault items

- **Certificate / key file:** add a .p12, .jks, .pem or .crt file. Notiq reads the alias, validity, SHA-1 and SHA-256, warns before it expires, and can save the certificate or public key. The private key is never exported this way.
- **Database**, **Cloud account**, **Software license** and **Crypto wallet**. Quick search never copies a wallet's recovery phrase or private key.
- A new item you close without filling in is removed. If you filled something in, Notiq asks: **Save** or **Discard**.

## 🔒 SSH and files

- When the vault locks, open SSH terminals and file managers are **covered by a lock screen**. Running commands and transfers carry on.
- The file manager has a button to **open an SSH terminal** on the same server.

## ✨ Also

- A tidier Settings page, and more room at the sides of the terminal and file manager.
- The "delete from Google Drive?" question is shorter, and a click outside it no longer closes it.
- A plain file moved into the vault, such as a .license file, always opens as text.

---

*You can safely close this tab — it won't open again until the next update. See the full history on the [releases page](https://github.com/trexolab-solution/notiq/releases).*
`;
