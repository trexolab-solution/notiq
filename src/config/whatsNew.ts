import { APP_VERSION } from "./app";

/**
 * "What's New", shown once after the app updates to a new version (`hooks/useAppStartup.ts`) and from
 * Settings → General. It is a short walk through the release: one slide per feature, each with a small animated
 * demo (`components/ui/WhatsNewDemos.tsx`) drawn from the app's own look, with made-up names only.
 *
 * Every release (a standing rule): the slides of `group: "new"` are rewritten for the release, each with an animated
 * demo (3 to 5 of them, in plain words), and `release-notes/<version>.md` is written for the update dialog. The slides
 * of `group: "also"` recap what Notiq already does, so people learn everything it offers; add one when a new area
 * ships, keep them true. A new kind of demo is a new entry in `DemoId` and in the demos file.
 */

export type DemoId = "rootsetup" | "rootapprove" | "rootagent" | "accessend" | "filetree" | "filecopy" | "refresh" | "regenkey" | "adminfile" | "sshfix" | "online" | "dashboard" | "dualpane" | "qrscan" | "switcher" | "backlinks" | "providers" | "autocomplete" | "tunnels" | "terminal" | "approve" | "tunnel" | "files" | "update" | "editor" | "vault" | "servers" | "autofill" | "share";

/** "new": in this release. "also": already in Notiq, shown again so nobody misses it. */
export type SlideGroup = "new" | "also";

export interface WhatsNewSlide {
  id: string;
  group: SlideGroup;
  demo: DemoId;
  title: string;
  /** One or two sentences. */
  body: string;
  /** A button that goes straight to the feature. */
  action?: { label: string; settings: "updates" | "vault" | "general" | "ai" };
}

export const WHATS_NEW_VERSION = APP_VERSION;
export const RELEASES_URL = "https://github.com/trexolab-solution/notiq/releases";

export const WHATS_NEW_SLIDES: WhatsNewSlide[] = [
  {
    id: "rootsetup",
    group: "new",
    demo: "rootsetup",
    title: "Set up root approvals in one click",
    body: "On an SSH entry, Set up server installs a small helper with the password saved there. Then a root command runs only after you approve it. Experimental: try it on a test server first.",
  },
  {
    id: "rootapprove",
    group: "new",
    demo: "rootapprove",
    title: "Approve root commands in a small window",
    body: "You see the command, who asked and why, then type your master password or use Windows Hello. The sudo password never goes to the agent. Unanswered requests run out on their own.",
  },
  {
    id: "rootagent",
    group: "new",
    demo: "rootagent",
    title: "Your AI agent knows how to ask",
    body: "An agent connected to Notiq can use run_as_root, and an agent on the server can be told how to ask when you set it up. History shows what you approved and denied.",
  },
  {
    id: "accessend",
    group: "new",
    demo: "accessend",
    title: "Access ends when you quit",
    body: "Use from your own terminal and AI agent access now switch off when Notiq quits. Switch an entry on again when you need it; its terminal name is remembered.",
  },
  {
    id: "filetree",
    group: "also",
    demo: "filetree",
    title: "A folder tree in the file manager",
    body: "The Folders button shows the server's folders as a tree. Open one, click to go there, or drop items on a folder to move them. Every row also has a checkbox.",
  },
  {
    id: "filecopy",
    group: "also",
    demo: "filecopy",
    title: "Copy, paste and drag between server and PC",
    body: "Ctrl+C and Ctrl+V copy on the server, and Ctrl while dropping copies instead of moving. Drag server items onto this PC's pane to download them.",
  },
  {
    id: "refresh",
    group: "also",
    demo: "refresh",
    title: "F5 refreshes the folder",
    body: "In the file manager, F5 or Ctrl+R reloads the folder you are in. The window no longer reloads, so the terminal and your server connections stay open.",
  },
  {
    id: "regenkey",
    group: "also",
    demo: "regenkey",
    title: "Regenerate an SSH key in one step",
    body: "A saved key now has a Regenerate key button. Type REPLACE once, then choose whether the old key is kept in Other key files or removed.",
  },
  {
    id: "adminfile",
    group: "also",
    demo: "adminfile",
    title: "Edit files that need administrator access",
    body: "Open and save protected files such as hosts. Notiq asks you first and remembers the answer for that file until you quit. The Admin chip in the status bar ends it sooner.",
  },
  {
    id: "sshfix",
    group: "also",
    demo: "sshfix",
    title: "Blocked SSH permissions, fixed in a click",
    body: "If another account can change your SSH config, ssh refuses to run. Notiq now says which account and file it is, and Fix permissions removes that account's access.",
  },
  {
    id: "online",
    group: "also",
    demo: "online",
    title: "Back online, back in sync",
    body: "If Notiq started without internet, it now notices when the connection returns, updates Settings and syncs your vault. No restart needed.",
    action: { label: "Vault settings", settings: "vault" },
  },
  {
    id: "qrscan",
    group: "also",
    demo: "qrscan",
    title: "Your own 2-step codes in the extension",
    body: "The extension's Codes tab now keeps codes for sites with no saved login: scan the QR code or type the key. They are not in your vault and not synced, and show only while the vault is unlocked. A site that has a login still saves its code into that login.",
  },
  {
    id: "update",
    group: "also",
    demo: "update",
    title: "Updates download in the background",
    body: "A ring on the update button shows the download while you keep working. The update window shows the release notes, and Restart to update installs it when it suits you.",
    action: { label: "Update settings", settings: "updates" },
  },
  {
    id: "tunnels",
    group: "also",
    demo: "tunnels",
    title: "Tunnels that stay open when the vault locks",
    body: "Choose Keep open on lock when you set up a tunnel. It keeps running after an idle timeout or a lock, until you disconnect or quit Notiq. Turn it off to close the tunnel with the lock.",
  },
  {
    id: "dashboard",
    group: "also",
    demo: "dashboard",
    title: "All your servers at a glance",
    body: "The server dashboard shows every saved server with its CPU, memory, fullest disk and uptime, live. Open it with Ctrl+K or by right-clicking an SSH entry.",
  },
  {
    id: "dualpane",
    group: "also",
    demo: "dualpane",
    title: "This PC beside the server",
    body: "Open your own folders next to the server's in the file manager. Drag files across, and Sync uploads only what is new or changed. Nothing is deleted on the server.",
  },
  {
    id: "switcher",
    group: "also",
    demo: "switcher",
    title: "Find anything with Ctrl+K",
    body: "One box for your notes, vault entries, servers and commands. Pick a server and its terminal opens.",
  },
  {
    id: "backlinks",
    group: "also",
    demo: "backlinks",
    title: "See which notes link here",
    body: "Under every note, Linked from lists the notes that point to it with a wiki link or a Markdown link, with the line that mentions it.",
  },
  {
    id: "providers",
    group: "also",
    demo: "providers",
    title: "Use any AI provider",
    body: "Pick a provider with one tap, or add your own: Groq, Mistral, DeepSeek, LM Studio or any OpenAI-compatible service. NVIDIA NIM is built in. Keys stay in your system keyring.",
    action: { label: "AI settings", settings: "ai" },
  },
  {
    id: "terminal",
    group: "also",
    demo: "terminal",
    title: "Your servers, from your own terminal",
    body: "Run ssh with a saved server in PowerShell, or pick it in VS Code Remote-SSH. Notiq signs in with the key or password from your vault. Turn it on with the power button on an SSH entry; it stays on until you quit Notiq.",
  },
  {
    id: "approve",
    group: "also",
    demo: "approve",
    title: "You allow every connection",
    body: "Before a new connection, Notiq shows the server and the program that started it. Your key and password never leave the vault.",
  },
  {
    id: "tunnel",
    group: "also",
    demo: "tunnel",
    title: "Tunnels from the SSH entry",
    body: "Open a port on your PC that leads to a port on the server, such as a database. Connect and disconnect from the entry; your ports are remembered.",
  },
  {
    id: "files",
    group: "also",
    demo: "files",
    title: "A file manager that keeps up",
    body: "Paste a screenshot straight into a server folder with Ctrl+V. Deleting shows progress, the Trash updates as you go, and one answer can cover a whole download when files already exist.",
  },
  {
    id: "editor",
    group: "also",
    demo: "editor",
    title: "Notes and code, with AI beside you",
    body: "Edit Markdown with a live preview, keep many files in tabs, and ask the built-in AI about the files you have open. Use a cloud, local or your own provider. Vault items are never sent to AI.",
  },
  {
    id: "vault",
    group: "also",
    demo: "vault",
    title: "An encrypted vault, on every device",
    body: "Keep logins, notes, SSH keys and certificates locked behind one password. Sync through your own Google Drive, and view and copy on your phone with the Android app.",
    action: { label: "Vault settings", settings: "vault" },
  },
  {
    id: "servers",
    group: "also",
    demo: "servers",
    title: "Servers, terminal and files in one place",
    body: "Open an SSH terminal or the file manager from a saved server. Upload, download, edit and zip, with no extra login.",
  },
  {
    id: "autofill",
    group: "also",
    demo: "autofill",
    title: "Autofill in your browser",
    body: "The Notiq extension fills logins and passkeys in Chrome and Edge. Every fill asks you first, and the vault stays on your PC.",
  },
  {
    id: "share",
    group: "also",
    demo: "share",
    title: "Phone Share",
    body: "Turn on WebDAV or the browser file manager to move files between your PC and your phone over your own Wi-Fi.",
  },
];
