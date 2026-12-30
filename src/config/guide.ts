/**
 * The Guide: one short chapter for each part of Notiq, each a few steps. A step names where to look in the app
 * (a spot on a small picture of the window, `ui/GuideMap.tsx`) and says one thing to do. Keep the words few:
 * the picture and the flow strip do most of the telling. Made-up names only; the app is public.
 *
 * Adding a chapter: add it here (3 to 5 steps), pick a `view` and `spot` that exist in `GUIDE_SPOTS`.
 */

export type GuideView = "app" | "entry" | "files" | "terminal" | "phone" | "browser";

/** Every spot a step may point at, per picture. The map draws each one; `guide.test.ts` checks the steps against this list. */
export const GUIDE_SPOTS: Record<GuideView, readonly string[]> = {
  app: ["tabs", "modes", "sync", "update", "rail-vault", "rail-whiteboard", "rail-settings", "sidebar", "editor", "terminal", "share"],
  entry: ["menu", "fields", "monitor", "power", "tunnel", "tunnel-dialog", "open-line", "root"],
  files: ["path", "toolbar", "list", "trash", "status"],
  terminal: ["command", "allow", "shell"],
  phone: ["download", "signin", "list", "codes"],
  browser: ["extension", "page", "approve"],
};

export type GuideIcon =
  | "pencil" | "vault" | "cloud" | "phone" | "server" | "files" | "terminal" | "tunnel" | "puzzle" | "wifi" | "sparkles" | "shield";

/** What a step's button does. It always names a real place in the app (or the web); the Guide closes first when it opens Settings or the palette. */
export type GuideAction =
  | { kind: "settings"; label: string; section: "general" | "ai" | "terminal" | "files" | "share" | "vault" | "updates" }
  | { kind: "palette"; label: string }
  | { kind: "url"; label: string; url: string };

export type GuideGroupId = "basics" | "vault" | "servers" | "more";

export const GUIDE_GROUPS: { id: GuideGroupId; title: string; blurb: string }[] = [
  { id: "basics", title: "Notes", blurb: "Write and find things" },
  { id: "vault", title: "Vault and devices", blurb: "Keep secrets safe and take them with you" },
  { id: "servers", title: "Servers", blurb: "SSH, terminal, files and tunnels" },
  { id: "more", title: "More", blurb: "Browser, phone folder, AI and upkeep" },
];

export interface GuideStep {
  /** The short name on the flow strip. */
  label: string;
  /** What to do, in one sentence. */
  text: string;
  /** Where it is in the app, as a path like "Title bar → cloud button". */
  where: string;
  view: GuideView;
  spot: string;
  /** Something shown on the picture next to the spot (a typed command, a field value). Made-up values. */
  sample?: string;
  /** A button that does this step for you, or goes to where it is done. Start its label with a verb. */
  action?: GuideAction;
}

export interface GuideChapter {
  id: string;
  group: GuideGroupId;
  title: string;
  /** What you get, in a few words. */
  tagline: string;
  icon: GuideIcon;
  steps: GuideStep[];
  /** A button under the steps. `url` opens in the browser. */
  link?: { label: string; url: string };
  /** A note in the warning colour under the steps, for what to be careful about. */
  care?: string;
}

const RELEASES = "https://github.com/trexolab-solution/notiq/releases";

export const GUIDE_LINKS = {
  releases: `${RELEASES}/latest`,
  /** Always the newest phone app: one fixed file on the "android" release, replaced each time (see mobile/app/release-apk.ps1). */
  phoneApk: `${RELEASES}/download/android/Notiq-android.apk`,
  site: "https://trexolab-solution.github.io/notiq/",
} as const;

export const GUIDE_CHAPTERS: GuideChapter[] = [
  {
    id: "editor",
    group: "basics",
    title: "Write notes",
    tagline: "Markdown files on your disk, with preview",
    icon: "pencil",
    steps: [
      { label: "Open", text: "Open a file or a whole folder, or press + for a new tab.", where: "Title bar → File, or the + in the tab bar", view: "app", spot: "tabs" },
      { label: "Write", text: "Type Markdown. Tables, task lists, Mermaid and maths work.", where: "The editor", view: "app", spot: "editor" },
      { label: "Switch view", text: "Pick Source, Preview or Split.", where: "Title bar → mode picker", view: "app", spot: "modes" },
      { label: "Find", text: "Ctrl+Shift+P runs any command. Ctrl+Shift+F searches every note.", where: "Anywhere", view: "app", spot: "editor", sample: "Ctrl+Shift+P", action: { kind: "palette", label: "Open the command palette" } },
    ],
  },
  {
    id: "vault",
    group: "vault",
    title: "Secure Vault",
    tagline: "Passwords, keys and private notes in one encrypted file",
    icon: "vault",
    steps: [
      { label: "Open", text: "Open the Vault from the rail on the left.", where: "Left rail → Vault", view: "app", spot: "rail-vault" },
      { label: "Protect", text: "Choose a master password. Keep the recovery key offline: nobody can reset it for you.", where: "Vault setup screen", view: "app", spot: "sidebar" },
      { label: "Add", text: "Add a login, SSH server, card, note or 2-step code.", where: "Vault list → New item", view: "app", spot: "sidebar" },
      { label: "Lock", text: "Ctrl+Alt+L locks it at once. It also locks by itself.", where: "Anywhere", view: "app", spot: "rail-vault", sample: "Ctrl+Alt+L", action: { kind: "settings", section: "vault", label: "Open vault settings" } },
    ],
    care: "Lose both the master password and the recovery key and the vault cannot be opened. Save the recovery key somewhere safe, offline.",
  },
  {
    id: "sync",
    group: "vault",
    title: "Same vault on every PC",
    tagline: "Encrypted on your PC first, then your own Google Drive",
    icon: "cloud",
    steps: [
      { label: "Cloud", text: "Click the cloud button.", where: "Title bar → cloud button", view: "app", spot: "sync" },
      { label: "Connect", text: "Choose Connect Google Drive and sign in. It is off until you do.", where: "Sync panel", view: "app", spot: "sync", action: { kind: "settings", section: "vault", label: "Open sync settings" } },
      { label: "Second PC", text: "On the other PC, pick Use my vault from Google Drive on the vault screen.", where: "Vault setup screen", view: "app", spot: "sidebar" },
      { label: "Done", text: "Edits follow you. If two PCs change one item, the newer is kept and the other goes to its history.", where: "Cloud button → Sync now", view: "app", spot: "sync" },
    ],
  },
  {
    id: "phone",
    group: "vault",
    title: "Vault on your phone",
    tagline: "View and copy your logins and 2-step codes (Android)",
    icon: "phone",
    steps: [
      { label: "Download", text: "Scan the code with your phone camera, or open the link on the phone. It is the APK for 64-bit Android.", where: "Phone camera or browser", view: "phone", spot: "download", action: { kind: "url", label: "Download the APK", url: GUIDE_LINKS.phoneApk } },
      { label: "Install", text: "Open the file and allow installs from your browser once. If Play Protect warns, choose Install anyway.", where: "Phone settings prompt", view: "phone", spot: "download" },
      { label: "Sign in", text: "Sign in with Google, then type your master password.", where: "Notiq phone app", view: "phone", spot: "signin" },
      { label: "Use", text: "Open a login to copy it, or the Codes tab for 2-step codes.", where: "Home · Recent · Codes", view: "phone", spot: "codes" },
    ],
    link: { label: "Download the Android app", url: GUIDE_LINKS.phoneApk },
    care: "View and copy only for now; it needs Vault Sync. The code is public and the file is signed with the author's key.",
  },
  {
    id: "ssh",
    group: "servers",
    title: "Save a server",
    tagline: "Sign-in details stay in the vault",
    icon: "server",
    steps: [
      { label: "New SSH", text: "In the vault, add a new SSH entry.", where: "Vault list → New item → SSH", view: "app", spot: "sidebar" },
      { label: "Details", text: "Fill in the host and user. Use a password or a key; Notiq can make a key for you.", where: "SSH entry", view: "entry", spot: "fields", sample: "alice@demo.example.com" },
      { label: "Watch", text: "Linux servers show CPU, memory and disks with live graphs.", where: "SSH entry → Server details", view: "entry", spot: "monitor" },
    ],
  },
  {
    id: "terminal-files",
    group: "servers",
    title: "Terminal and file manager",
    tagline: "Built in, nothing to install",
    icon: "files",
    steps: [
      { label: "Right-click", text: "Right-click the server and choose Open in terminal or Open file manager.", where: "Vault list → right-click", view: "entry", spot: "menu" },
      { label: "Browse", text: "Browse folders, open and edit files, drag files in to upload.", where: "File manager", view: "files", spot: "list" },
      { label: "Paste", text: "Ctrl+V uploads files you copied, or a screenshot.", where: "File manager", view: "files", spot: "toolbar", sample: "Ctrl+V" },
      { label: "Trash", text: "Deleted items go to the server's Trash first. Restore them from there.", where: "File manager → Trash", view: "files", spot: "trash" },
    ],
  },
  {
    id: "own-terminal",
    group: "servers",
    title: "SSH from your own terminal",
    tagline: "PowerShell, Command Prompt and VS Code (Windows)",
    icon: "terminal",
    steps: [
      { label: "Turn on", text: "On the SSH entry, press the power button under Use from your own terminal.", where: "SSH entry → Use from your own terminal", view: "entry", spot: "power", action: { kind: "settings", section: "vault", label: "Open terminal access settings" } },
      { label: "Run", text: "In PowerShell or Command Prompt run ssh with the entry's name. In VS Code pick the same name.", where: "Any terminal", view: "terminal", spot: "command", sample: "ssh demo-server" },
      { label: "Allow", text: "Notiq asks first and shows which program started it. Allow it.", where: "Notiq window", view: "terminal", spot: "allow" },
      { label: "Work", text: "You are in. scp, sftp and git work the same way.", where: "Your terminal", view: "terminal", spot: "shell" },
    ],
    care: "Your key and password never leave the vault, but Notiq has to be running. It switches off when Notiq quits, so turn it on again when you need it.",
  },
  {
    id: "root-commands",
    group: "servers",
    title: "Approve root commands",
    tagline: "An AI agent gets root only when you say so (Linux, experimental)",
    icon: "shield",
    steps: [
      { label: "Set up", text: "On the SSH entry, press Set up server under Approve root commands. Try it on a test server first.", where: "SSH entry → Approve root commands", view: "entry", spot: "root" },
      { label: "Switch on", text: "Choose Reconnect after unlock to remember this server on this PC. Locking pauses approvals. Switching off stops retries and clears the choice.", where: "SSH entry → Approve root commands", view: "entry", spot: "root" },
      { label: "Ask", text: "The agent runs notiq-run on the server, or run_as_root through Notiq, instead of sudo.", where: "On the server", view: "terminal", spot: "command", sample: "notiq-run -- id" },
      { label: "Approve", text: "A small window shows the command and why. Type your master password, or deny it.", where: "Approval window", view: "terminal", spot: "allow" },
    ],
    care: "Give the agent its own server user without sudo. An agent that shares an account with sudo can get around the approvals.",
  },
  {
    id: "tunnel",
    group: "servers",
    title: "SSH tunnel",
    tagline: "Reach ports on your server as if they were on this PC",
    icon: "tunnel",
    steps: [
      { label: "Set up", text: "Press the tunnel button on the SSH entry.", where: "SSH entry → tunnel button", view: "entry", spot: "tunnel" },
      { label: "Ports", text: "Type the port on this PC and the port on the server. Add more tunnels for more ports. They are saved.", where: "Tunnel window", view: "entry", spot: "tunnel-dialog", sample: "8080 → 3000" },
      { label: "Connect", text: "Save and connect. Copy or open each address, and close one tunnel without the rest.", where: "SSH entry → Connect", view: "entry", spot: "open-line", sample: "127.0.0.1:8080" },
    ],
    care: "Any program or web page on this PC can use the open port, with no login. Forward only services that ask for one. You choose if it stays open after the vault locks.",
  },
  {
    id: "autofill",
    group: "more",
    title: "Autofill in your browser",
    tagline: "Fill logins and 2-step codes, approved in Notiq",
    icon: "puzzle",
    steps: [
      { label: "Install", text: "Download the extension zip from the releases page and add it in your browser's extensions page.", where: "Browser → Extensions → Load unpacked", view: "browser", spot: "extension", action: { kind: "url", label: "Open the releases page", url: GUIDE_LINKS.releases } },
      { label: "Visit", text: "Open a site you have a login for.", where: "Browser", view: "browser", spot: "page" },
      { label: "Approve", text: "A small Notiq window shows which site asks. Pick the login and allow it.", where: "Notiq window", view: "browser", spot: "approve" },
    ],
  },
  {
    id: "phone-share",
    group: "more",
    title: "Folder on your phone",
    tagline: "Browse a folder of your PC over Wi-Fi",
    icon: "wifi",
    steps: [
      { label: "Open", text: "Click WebDAV in the status bar.", where: "Status bar → WebDAV", view: "app", spot: "share", action: { kind: "settings", section: "share", label: "Open WebDAV settings" } },
      { label: "Pick", text: "Choose one folder to share, then start sharing.", where: "WebDAV panel", view: "app", spot: "share" },
      { label: "Scan", text: "Scan the QR code with your phone, or add the address to a WebDAV app.", where: "Your phone", view: "phone", spot: "list" },
    ],
    care: "It works on your Wi-Fi only and stops when you close Notiq. Without HTTPS the link is plain, so use a network you trust.",
  },
  {
    id: "ai",
    group: "more",
    title: "AI, only if you want it",
    tagline: "Local with Ollama, or your own key",
    icon: "sparkles",
    steps: [
      { label: "Settings", text: "Open Settings and choose AI.", where: "Left rail → Settings → AI", view: "app", spot: "rail-settings", action: { kind: "settings", section: "ai", label: "Open AI settings" } },
      { label: "Choose", text: "Pick Ollama on this PC, Ollama Cloud, OpenRouter, NVIDIA NIM or your own provider, and add your key if needed.", where: "Settings → AI", view: "app", spot: "editor" },
      { label: "Ask", text: "Chat beside your note, or let it complete as you type.", where: "Editor → sparkle button", view: "app", spot: "editor" },
    ],
    care: "Off by default. Vault items are never sent to AI.",
  },
  {
    id: "safe",
    group: "more",
    title: "Back up, share, stay updated",
    tagline: "The small things that save you later",
    icon: "shield",
    steps: [
      { label: "Back up", text: "Export a backup file now and then, and keep the recovery key.", where: "Settings → Vault → Backup", view: "app", spot: "rail-settings", action: { kind: "settings", section: "vault", label: "Open backup settings" } },
      { label: "Share", text: "Send a few items with their own password, not the whole vault.", where: "Vault list → right-click → Share…", view: "app", spot: "sidebar" },
      { label: "Update", text: "New versions download in the background. Restart Notiq to finish.", where: "Title bar → update button", view: "app", spot: "update", action: { kind: "settings", section: "updates", label: "Open update settings" } },
    ],
  },
];
