/**
 * Notes that reach servers: an `ssh://Name` link opens that saved server in the terminal, and a shell code block can
 * be run in the terminal. Both go through small request buses, since the note preview doesn't own the terminal.
 */

/** A name as a slug: "Trexolab VPS" → "trexolab-vps" (the form an SSH config alias takes). */
export const slugName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** The name an `ssh:` link points at ("ssh://Trexolab%20VPS" → "Trexolab VPS"), or null for anything else. */
export function sshLinkName(href: string): string | null {
  const m = /^ssh:(?:\/\/)?(.+)$/i.exec(href.trim());
  if (!m) return null;
  let name = m[1];
  try { name = decodeURIComponent(name); } catch { /* keep as written */ }
  name = name.replace(/\/+$/, "").trim();
  return name ? name : null;
}

/**
 * The saved SSH entry a link name means, among `items` (vault listing): an entry whose name is the same (any case),
 * else whose name has the same slug, else (for `user@host` or `host`) none: the caller can still match by host.
 */
export function matchSshEntry(name: string, items: { rel: string; ext: string; dir?: boolean; trashed_at?: number | null }[]): string | null {
  const ssh = items.filter((i) => i.ext === "ssh" && !i.dir && !i.trashed_at);
  const base = (rel: string) => rel.replace(/\.nqv$/i, "").split("/").pop() ?? rel;
  const want = name.trim().toLowerCase();
  const exact = ssh.find((i) => base(i.rel).toLowerCase() === want) ?? ssh.find((i) => i.rel.replace(/\.nqv$/i, "").toLowerCase() === want);
  if (exact) return exact.rel;
  const slug = slugName(name);
  return slug ? ssh.find((i) => slugName(base(i.rel)) === slug)?.rel ?? null : null;
}

/** Shell languages a code block can be run from. */
const SHELL_LANGS = new Set(["bash", "sh", "shell", "zsh", "fish", "console", "terminal", "powershell", "ps1", "pwsh", "cmd", "bat"]);
export const isShellLang = (lang: string | undefined) => !!lang && SHELL_LANGS.has(lang.toLowerCase());

/** A `console` / `terminal` block shows prompts: "$ ls" runs "ls", and lines without a prompt (output) are left out. */
export function runnableText(code: string, lang: string | undefined): string {
  const text = code.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  if (!lang || !/^(console|terminal)$/i.test(lang)) return text;
  const lines = text.split("\n");
  const prompted = lines.filter((l) => /^\s*[$#>] /.test(l));
  return prompted.length ? prompted.map((l) => l.replace(/^\s*[$#>] /, "")).join("\n") : text;
}

// ── request buses ────────────────────────────────────────────────────────────

type Fn<T> = (v: T) => void;
function bus<T>() {
  const ls = new Set<Fn<T>>();
  return {
    emit: (v: T) => { ls.forEach((l) => l(v)); return ls.size > 0; },
    on: (l: Fn<T>) => { ls.add(l); return () => { ls.delete(l); }; },
  };
}

const linkBus = bus<string>();
/** Asks the app to open the saved server `name` (from an `ssh:` link) in the terminal. */
export const requestSshLink = (name: string) => linkBus.emit(name);
export const onSshLink = linkBus.on;

export interface TerminalInput { command: string; run: boolean }
let pendingInput: TerminalInput | null = null;
const inputBus = bus<TerminalInput>();
/** Types `command` into the active terminal (opening the panel, with a new shell when it has none). */
export function requestTerminalInput(input: TerminalInput): void {
  pendingInput = input;
  if (inputBus.emit(input)) pendingInput = null;
}
/** A request made before the terminal panel was mounted (cleared). */
export function takePendingTerminalInput(): TerminalInput | null { const p = pendingInput; pendingInput = null; return p; }
export const onTerminalInput = inputBus.on;
