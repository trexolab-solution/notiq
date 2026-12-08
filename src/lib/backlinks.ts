import { normNote as norm, fileBasename } from "./resolveNote";

/** `normNote`, without throwing on a stray "%" in a name. */
const normNote = (s: string): string => { try { return norm(s); } catch { return norm(s.replace(/%/g, "%25")); } };

/**
 * Backlinks: the notes that link to the one shown, by `[[Title]]` (also `[[Title|label]]` and `[[Title#heading]]`)
 * or by a Markdown link to its file (`[text](Other note.md)`). Links in code are not links. Names are compared the
 * way the preview resolves them (lib/resolveNote): any case, `.md` dropped, dashes and underscores as spaces.
 */

export interface LinkSource { id: string; title: string; content: string }
export interface Backlink { id: string; title: string; /** The line holding the first link, shortened. */ snippet: string; count: number }

const WIKI = /\[\[([^\]\n]+)\]\]/g;
const MD_LINK = /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const SNIPPET = 140;

/** The text with fenced code blocks and inline code blanked out (line breaks kept, so line numbers still match). */
export function withoutCode(md: string): string {
  return md
    .replace(/^(\s*)(```|~~~)[^\n]*\n[\s\S]*?(?:^\s*\2[^\n]*$|(?![\s\S]))/gm, (m) => m.replace(/[^\n]/g, " "))
    .replace(/`[^`\n]+`/g, (m) => " ".repeat(m.length));
}

/** The normalised name a link points at, or null for a web, mail, app or in-page link. */
function targetOf(href: string): string | null {
  let h = href.trim();
  try { h = decodeURI(h); } catch { /* keep as written */ }
  if (/^note:\/\//i.test(h)) return normNote(h.slice(7));
  if (!h || h.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(h)) return null;
  try { return normNote(fileBasename(h)); } catch { return null; }
}

/** Every note name `md` links to, once each, normalised. */
export function linkTargets(md: string): string[] {
  const text = withoutCode(md);
  const out = new Set<string>();
  for (const m of text.matchAll(WIKI)) {
    const name = m[1].split("|")[0].split("#")[0];
    if (name.trim()) out.add(normNote(name));
  }
  for (const m of text.matchAll(MD_LINK)) {
    const t = targetOf(m[1]);
    if (t) out.add(t);
  }
  return [...out];
}

/** How often `md` links to `target` (normalised), and the first line that does. */
function linksTo(md: string, target: string): { count: number; line: string } {
  const lines = withoutCode(md).split("\n");
  const raw = md.split("\n");
  let count = 0;
  let line = "";
  lines.forEach((l, i) => {
    let here = 0;
    for (const m of l.matchAll(WIKI)) if (normNote(m[1].split("|")[0].split("#")[0]) === target) here++;
    for (const m of l.matchAll(MD_LINK)) if (targetOf(m[1]) === target) here++;
    if (here && !line) line = raw[i];
    count += here;
  });
  return { count, line };
}

/** A line made readable: link brackets dropped, Markdown marks trimmed, shortened. */
export function snippetOf(line: string): string {
  const s = line
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_, t, label) => label || t)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:[-*+]|\d+\.|>|#{1,6})\s+/, "")
    .replace(/[*_~]{1,3}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > SNIPPET ? `${s.slice(0, SNIPPET - 1)}…` : s;
}

/** The notes among `sources` linking to `title` (never the note itself), most links first, then by title. */
export function findBacklinks(title: string, selfId: string, sources: LinkSource[]): Backlink[] {
  const target = normNote(title);
  if (!target) return [];
  const found: Backlink[] = [];
  for (const s of sources) {
    if (s.id === selfId || (!s.content.includes("[[") && !s.content.includes("]("))) continue;
    const { count, line } = linksTo(s.content, target);
    if (count) found.push({ id: s.id, title: s.title, snippet: snippetOf(line), count });
  }
  return found.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
}
