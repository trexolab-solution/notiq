/**
 * Saved terminal commands ("snippets"). A server's own snippets live in its SSH entry (field `snippets`, encrypted
 * and synced with the vault); snippets for every server live on this device (`pref:sshSnippets`), so they must not
 * hold secrets. The terminal's Snippets menu shows both: the server's first.
 */

export interface Snippet {
  id: string;
  name: string;
  command: string;
}

export const MAX_SNIPPETS = 200;
const MAX_NAME = 120;
const MAX_COMMAND = 8000;
const KEY = "pref:sshSnippets";
/** Fired when the snippets for every server change (the menu and the editor stay in sync). */
export const SNIPPETS_EVENT = "snippets:changed";

export const newSnippetId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** The well-formed snippets of a stored JSON list (anything else is dropped). */
export function parseSnippets(raw: string | null | undefined): Snippet[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [];
    const out: Snippet[] = [];
    for (const s of list.slice(0, MAX_SNIPPETS)) {
      if (!s || typeof s !== "object") continue;
      const { id, name, command } = s as Record<string, unknown>;
      if (typeof command !== "string" || !command.trim()) continue;
      out.push({
        id: typeof id === "string" && id ? id.slice(0, 40) : newSnippetId(),
        name: typeof name === "string" ? name.slice(0, MAX_NAME) : "",
        command: command.slice(0, MAX_COMMAND),
      });
    }
    return out;
  } catch { return []; }
}

/** Stored form; rows without a command are left out. */
export const serializeSnippets = (list: Snippet[]): string =>
  JSON.stringify(list.filter((s) => s.command.trim()).slice(0, MAX_SNIPPETS).map(({ id, name, command }) => ({ id, name: name.trim(), command })));

/** What a row shows as its name: the given one, else the command's first line. */
export const snippetLabel = (s: Snippet): string => s.name.trim() || s.command.trim().split(/\r?\n/)[0].slice(0, 80);

/** Rows matching `query` (name or command, every word). */
export function filterSnippets(list: Snippet[], query: string): Snippet[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((s) => { const hay = `${s.name}\n${s.command}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
}

/**
 * What to type into the terminal. `run`: every line is entered (as if typed and Enter pressed). Otherwise the text
 * without its trailing newlines, for the terminal to paste at the prompt.
 */
export function snippetInput(command: string, run: boolean): string {
  const text = command.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  return run ? `${text.replace(/\n/g, "\r")}\r` : text;
}

export function readGlobalSnippets(): Snippet[] {
  try { return parseSnippets(localStorage.getItem(KEY)); } catch { return []; }
}

export function writeGlobalSnippets(list: Snippet[]): void {
  try { localStorage.setItem(KEY, serializeSnippets(list)); } catch { /* storage unavailable */ }
  try { window.dispatchEvent(new Event(SNIPPETS_EVENT)); } catch { /* no window */ }
}
