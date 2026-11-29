/**
 * A vault item's type is a short word, like a file extension. A plain file moved into the vault can end in the same
 * word as an entry type ("server.cert", "app.license"): its text must open as text. Opened as that entry's form it
 * would look empty, and saving the form would write over the text.
 */
import { SECRET_KINDS } from "./secretEntry";

const isEntryType = (ext: string) => ext === "login" || ext === "codes" || !!SECRET_KINDS[ext];

/** True when `content` is what Notiq itself writes for an entry of this type (nothing yet counts too). */
export function isEntryContent(ext: string, content: string): boolean {
  if (content.trim() === "") return true;
  try {
    const o = JSON.parse(content) as Record<string, unknown> | null;
    if (!o || typeof o !== "object" || Array.isArray(o)) return false;
    // Schema entries always name their own kind; logins and recovery codes carry a title or a version.
    return SECRET_KINDS[ext] ? o.kind === ext : "title" in o || "v" in o;
  } catch {
    return false;
  }
}

/** The type a stored item is to be treated as: its own, or plain text when it only looks like an entry by name. */
export function typeOfStored(ext: string, content: string): string {
  const lower = ext.toLowerCase();
  return isEntryType(lower) && !isEntryContent(lower, content) ? "txt" : ext;
}

/** The type a plain file gets when it is moved into the vault: never an entry type. */
export const typeForMovedFile = (ext: string): string => (isEntryType(ext.toLowerCase()) ? "txt" : ext);
