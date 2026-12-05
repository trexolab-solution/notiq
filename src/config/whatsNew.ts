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

Use the servers saved in your vault from your own terminal and VS Code.

## 🖥️ SSH from your own terminal (Windows, off until you turn it on)

- Open an SSH entry and press the power button under **Use from your own terminal**. Then run \`ssh <name>\` in PowerShell, or pick the same name in VS Code Remote-SSH. \`scp\`, \`sftp\` and \`git\` work too.
- **Your key and password stay in the vault.** Notiq signs in to the server itself, and asks you to allow each new connection.
- Turning it on adds the server to your SSH config (a backup is made first). You can unlink it or turn it off from the same card.
- Notiq has to be running. Servers that ask for a one-time code, and remote forwarding (\`-R\`), are not supported yet.

## 🔒 Also

- The built-in terminal and file manager now refuse connections that a server tries to open back to your PC.

---

*You can safely close this tab — it won't open again until the next update. See the full history on the [releases page](https://github.com/trexolab-solution/notiq/releases).*
`;
