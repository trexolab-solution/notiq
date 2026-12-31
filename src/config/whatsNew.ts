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

export type DemoId = "safeSave" | "fileVersions" | "resumeWork" | "vaultShortcuts" | "fileSearch" | "remoteEditor" | "rememberApproval" | "reconnectApproval" | "rootsetup" | "rootapprove" | "rootagent" | "accessend" | "filetree" | "filecopy" | "refresh" | "regenkey" | "adminfile" | "sshfix" | "online" | "dashboard" | "dualpane" | "qrscan" | "switcher" | "backlinks" | "providers" | "autocomplete" | "tunnels" | "terminal" | "approve" | "tunnel" | "files" | "update" | "editor" | "vault" | "servers" | "autofill" | "share";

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
export const SLIDES_FOR = "0.40.0";
export const RELEASES_URL = "https://github.com/trexolab-solution/notiq/releases";

export const WHATS_NEW_SLIDES: WhatsNewSlide[] = [
  {
    id: "0.40.0-safeSave",
    group: "new",
    demo: "safeSave",
    title: "Save remote edits more safely",
    body: "Notiq checks the server copy again before replacing a file. Compare changes side by side or use Save with sudo for protected Linux files.",
  },
  {
    id: "0.40.0-fileVersions",
    group: "new",
    demo: "fileVersions",
    title: "Go back to a previous version",
    body: "Open File history to enable encrypted backups. Keep 5, 10 or 20 copies per file on this device, compare with your draft and confirm before restoring.",
  },
  {
    id: "0.40.0-resumeWork",
    group: "new",
    demo: "resumeWork",
    title: "Return to your workspace",
    body: "In General settings, turn on workspace restore. After unlocking, choose whether to reconnect your file tabs and terminal panes. No commands are replayed.",
  },
  {
    id: "0.40.0-vaultShortcuts",
    group: "new",
    demo: "vaultShortcuts",
    title: "Keep logins within reach",
    body: "Use Recent or Pinned in the vault sidebar. Copy a username or password directly, or jump to a server’s files.",
  },
  {
    id: "0.40.0-fileSearch",
    group: "new",
    demo: "fileSearch",
    title: "Find files beyond the current folder",
    body: "Search subfolders by name, reopen transfer progress and use the editor toolbar to find or replace text.",
  },
  {
    id: "server-readings",
    group: "also",
    demo: "dashboard",
    title: "Spot a busy server sooner",
    body: "Open the server dashboard with Ctrl+K. Larger readings and text labels make CPU, memory and disk usage easier to compare and highlight servers that need attention.",
  },
  {
    id: "compact-autofill",
    group: "also",
    demo: "autofill",
    title: "Keep login fields in reach",
    body: "Notiq Autofill shows the site name and moves suggestions clear of nearby fields. The toolbar popup separates Fill from the copy actions.",
    action: { label: "Vault settings", settings: "vault" },
  },
  {
    id: "rootagent",
    group: "also",
    demo: "rootagent",
    title: "Your AI agent explains itself in four lines",
    body: "Agents are asked for What, Why, Changes and Undo. They are the agent's words, not checked by Notiq. For an agent on a server, use Set up again on its SSH entry to give it the new note.",
  },
  {
    id: "qrscan",
    group: "also",
    demo: "qrscan",
    title: "2-step codes for any site, in the extension",
    body: "Scan the QR code or type the key in the extension. For a site with a saved login you choose: into the login in your vault, or kept in the extension only, where it is not synced.",
  },
  {
    id: "accessend",
    group: "also",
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
    id: "servers",
    group: "also",
    demo: "servers",
    title: "Servers, terminal and files in one place",
    body: "Open an SSH terminal or the file manager from a saved server. Upload, download, edit and zip, with no extra login.",
  },
];
