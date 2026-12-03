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

Website icons for your logins, and a redesigned phone app.

## 🖼️ Site icons (off until you turn them on)

- Turn on in **Settings → Vault → Site icons**. Icons show in the vault list, quick search and the autofill prompt.
- Notiq asks each login's website for its icon, going where that site points, as a browser would. **Those sites, their servers and your network can then tell which sites you have logins for.**
- No user name, password or cookie is sent. Icons are kept encrypted on this PC and are deleted when you turn it off.

## 📱 Android app (view and copy)

- New dock: **Home, Recent, Codes, Settings**, in the desktop's colours.
- 2-step codes in one place with a countdown ring; logins with a passkey are marked.
- It syncs quietly after unlocking, and warns when its copy is over a week old.
- The APK on the release page is for 64-bit Android phones. Google sign-in works only for accounts the app is set up for.

---

*You can safely close this tab — it won't open again until the next update. See the full history on the [releases page](https://github.com/trexolab-solution/notiq/releases).*
`;
