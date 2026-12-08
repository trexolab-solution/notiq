/**
 * The quick switcher's vault part: entries whose name matches what was typed, best first. Names and folders only;
 * nothing is read from an entry until it is opened.
 */

export interface SwitchItem { rel: string; name: string; folder: string; ext: string }

/** The vault listing as switcher items (no folders, nothing in the Recycle Bin). */
export function switchItems(items: { rel: string; ext: string; dir?: boolean; trashed_at?: number | null }[]): SwitchItem[] {
  return items
    .filter((i) => !i.dir && !i.trashed_at && /\.nqv$/i.test(i.rel))
    .map((i) => {
      const path = i.rel.replace(/\\/g, "/").replace(/\.nqv$/i, "");
      const at = path.lastIndexOf("/");
      return { rel: i.rel, name: at >= 0 ? path.slice(at + 1) : path, folder: at >= 0 ? path.slice(0, at) : "", ext: i.ext };
    });
}

/** How well `name` matches `q` (lower case): 3 starts with it, 2 a word starts with it, 1 contains it, 0 no match. */
export function matchScore(name: string, q: string): number {
  const n = name.toLowerCase();
  if (!q) return 0;
  if (n.startsWith(q)) return 3;
  const at = n.indexOf(q);
  if (at < 0) return 0;
  return /[\s\-_./(]/.test(n[at - 1] ?? "") ? 2 : 1;
}

/** The items matching `query` (name first, then folder), best and shortest first, at most `limit`. */
export function matchItems(items: SwitchItem[], query: string, limit = 30): SwitchItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return items
    .map((it) => ({ it, s: Math.max(matchScore(it.name, q) * 2, matchScore(`${it.folder}/${it.name}`, q)) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.it.name.length - b.it.name.length || a.it.name.localeCompare(b.it.name))
    .slice(0, limit)
    .map((x) => x.it);
}

/** Ctrl+K opens the switcher, except where Ctrl+K already means something: the editor (link) and the terminal. */
export function isSwitcherKey(e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "key" | "target">): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "k") return false;
  const t = e.target as Element | null;
  return !t?.closest?.(".monaco-editor, .xterm, [data-terminal]");
}
