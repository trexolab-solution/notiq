/**
 * The release note shown in the update dialog. It comes from the release body (`release-notes/<version>.md`, put
 * there by the release workflow): one summary line, then short bullets. Anything after a `---` line is for the
 * GitHub page (download help) and isn't shown here.
 */
export interface ParsedNotes {
  summary: string | null;
  items: string[];
}

const SUMMARY_MAX = 600;
const ITEM_MAX = 400;
const ITEMS_MAX = 12;

export function parseReleaseNotes(body: string | null | undefined): ParsedNotes {
  if (!body) return { summary: null, items: [] };
  const shown = body.split(/^\s*-{3,}\s*$/m)[0] ?? "";
  const summary: string[] = [];
  const items: string[] = [];
  for (const raw of shown.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    if (bullet) items.push(bullet[1].trim().slice(0, ITEM_MAX));
    else if (!items.length) summary.push(line.replace(/^#+\s*/, ""));
  }
  const text = summary.join(" ").slice(0, SUMMARY_MAX);
  return { summary: text || null, items: items.slice(0, ITEMS_MAX) };
}

/** `**bold**` and `code` in a line, nothing else: notes are plain text, never HTML. */
export type Piece = { text: string; kind: "plain" | "bold" | "code" };

export function inlinePieces(line: string): Piece[] {
  const pieces: Piece[] = [];
  const re = /\*\*(.+?)\*\*|`([^`]+)`/g;
  let last = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    if (m.index > last) pieces.push({ text: line.slice(last, m.index), kind: "plain" });
    pieces.push(m[1] !== undefined ? { text: m[1], kind: "bold" } : { text: m[2], kind: "code" });
    last = m.index + m[0].length;
  }
  if (last < line.length) pieces.push({ text: line.slice(last), kind: "plain" });
  return pieces;
}

/** The part of a release body meant for the update dialog: everything before the first `---` line (the rest is download help for the GitHub page). */
export function releaseNotesBody(body: string | null | undefined): string {
  if (!body) return "";
  return (body.split(/^\s*-{3,}\s*$/m)[0] ?? "").trim().slice(0, 4000);
}
