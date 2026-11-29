/**
 * "Certificate / key file" vault entries: the files are the entry's attachments; what they say about themselves
 * (read in Rust, src-tauri/src/cert_info.rs) is kept in the entry, so it also shows on the phone and in Vault health
 * without opening any file. Pure helpers; unit-tested in certEntry.test.ts.
 */
import { extOf } from "./attachmentKinds";
import { parseSecret, serializeSecret, type SecretEntry } from "./secretEntry";

export const CERT_EXT = "cert";

export interface CertInfo {
  alias: string | null;
  subject: string;
  issuer: string;
  notBeforeMs: number;
  notAfterMs: number;
  sha1: string;
  sha256: string;
  selfSigned: boolean;
}

export type CertFormat = "pem" | "der" | "pkcs12" | "jks";

export interface CertReport {
  format: CertFormat;
  hasPrivateKey: boolean;
  certs: CertInfo[];
  truncated: boolean;
}

/** The report of one attached file. */
export interface FileDetails extends CertReport {
  id: string;
  name: string;
}

/** What of a certificate can be saved to give to others. */
export type PublicPart = "certificate" | "publicKey";

/** A file name for a saved public part: the alias or entry name, with nothing a file system refuses. */
export function exportName(base: string, part: PublicPart): string {
  const safe = base.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "").slice(0, 80).trim();
  return `${safe || "certificate"}-${part === "certificate" ? "certificate" : "public-key"}.pem`;
}

export const FORMAT_LABEL: Record<CertFormat, string> = {
  pem: "PEM", der: "DER", pkcs12: "PKCS#12 keystore", jks: "Java keystore",
};

/** Files that are worth looking into. Others can be attached too; no details are read from them. */
export const CERT_FILE_EXTS = ["p12", "pfx", "jks", "keystore", "pem", "crt", "cer", "der", "key"];
const READABLE = new Set(CERT_FILE_EXTS);
export const isCertFile = (name: string): boolean => READABLE.has(extOf(name));

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function certOf(v: unknown): CertInfo | null {
  const c = v as Partial<CertInfo> | null;
  if (!c || typeof c !== "object" || !str(c.sha256)) return null;
  return {
    alias: str(c.alias) || null, subject: str(c.subject), issuer: str(c.issuer),
    notBeforeMs: num(c.notBeforeMs), notAfterMs: num(c.notAfterMs),
    sha1: str(c.sha1), sha256: str(c.sha256), selfSigned: c.selfSigned === true,
  };
}

/** The stored details; anything unreadable is left out. */
export function parseDetails(raw: string | undefined): FileDetails[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return [];
    return list.flatMap((v): FileDetails[] => {
      const f = v as Partial<FileDetails> | null;
      if (!f || typeof f !== "object" || !str(f.id) || !(str(f.format) in FORMAT_LABEL)) return [];
      return [{
        id: str(f.id), name: str(f.name), format: f.format as CertFormat,
        hasPrivateKey: f.hasPrivateKey === true, truncated: f.truncated === true,
        certs: Array.isArray(f.certs) ? f.certs.flatMap((c) => certOf(c) ?? []) : [],
      }];
    });
  } catch {
    return [];
  }
}

/** One order of keys, whether the details were read just now or kept from before. */
const ordered = (f: FileDetails): FileDetails => ({
  id: f.id, name: f.name, format: f.format, hasPrivateKey: f.hasPrivateKey, truncated: f.truncated,
  certs: f.certs.flatMap((c) => certOf(c) ?? []),
});

export const serializeDetails = (list: FileDetails[]): string => (list.length ? JSON.stringify(list.map(ordered)) : "");

/**
 * The details after looking at the files again: files that are gone drop out, files read now are replaced, and a file
 * that couldn't be read now (say the password was changed in the form) keeps what was read before.
 */
export function mergeDetails(stored: FileDetails[], present: { id: string }[], read: FileDetails[]): FileDetails[] {
  return present.flatMap((a) => read.find((r) => r.id === a.id) ?? stored.find((s) => s.id === a.id) ?? []);
}

export const EXPIRY_SOON_DAYS = 30;
const DAY = 86_400_000;

export type ExpiryState = "expired" | "soon" | "ok";
export interface Expiry { atMs: number; state: ExpiryState; days: number }

export function expiryAt(atMs: number, now: number): Expiry {
  const days = Math.floor((atMs - now) / DAY);
  return { atMs, days, state: atMs <= now ? "expired" : days < EXPIRY_SOON_DAYS ? "soon" : "ok" };
}

/**
 * When the entry needs attention first: the earliest "valid until" among the certificates read from its files. Null
 * when no certificate was read.
 */
export function entryExpiry(entry: SecretEntry, now = Date.now()): Expiry | null {
  const dates = parseDetails(entry.fields.certDetails).flatMap((f) => f.certs.map((c) => c.notAfterMs)).filter((ms) => ms !== 0);
  return dates.length ? expiryAt(Math.min(...dates), now) : null;
}

export function expiryText(e: Expiry): string {
  const date = new Date(e.atMs).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  if (e.state === "expired") return `Expired on ${date}`;
  if (e.state === "soon") return e.days < 1 ? `Expires today (${date})` : `Expires in ${e.days} ${e.days === 1 ? "day" : "days"} (${date})`;
  return `Valid until ${date}`;
}

/** What to say when a file couldn't be read. `code` is the Rust side's fixed code. */
export function inspectMessage(code: string): string {
  switch (code) {
    case "CERT_PASSWORD_NEEDED": return "Type the file password above to read its details.";
    case "CERT_WRONG_PASSWORD": return "The file password above doesn't open this file.";
    case "CERT_NOT_RECOGNISED": return "No certificate details can be read from this kind of file. The file itself is kept.";
    case "CERT_NOT_FOUND": return "That certificate isn't in this file any more.";
    case "CERT_TOO_BIG": return "This file is too large to read details from. The file itself is kept.";
    case "CERT_BUSY": return "Another file is still being read. Open this entry again in a moment.";
    default: return "The details of this file couldn't be read. The file itself is kept.";
  }
}

/** Names a new entry gets by itself; such a name gives way to the first file's name. */
export const isDefaultCertName = (title: string): boolean => {
  const t = title.trim();
  return t === "" || /^New certificate( \d+)?$/i.test(t);
};

export const titleFromFile = (name: string): string => name.replace(/\.[^.]+$/, "").trim() || name;

/** The names the files give their keys and certificates, those of files with a private key first. */
const aliasesIn = (list: FileDetails[]): string[] =>
  [...list].sort((a, b) => Number(b.hasPrivateKey) - Number(a.hasPrivateKey)).flatMap((f) => f.certs.flatMap((c) => c.alias ?? []));

/**
 * The key alias after looking at the files: filled in when empty, and replaced when it had come from a file that is
 * no longer there. A name the user typed stays.
 */
function aliasFor(current: string, before: FileDetails[], after: FileDetails[]): string {
  const found = aliasesIn(after);
  const fromRemovedFile = aliasesIn(before).includes(current) && !found.includes(current);
  return !current.trim() || fromRemovedFile ? found[0] ?? (fromRemovedFile ? "" : current) : current;
}

/**
 * The entry's content after its files were looked at, or null when nothing changes. Only the details, the key alias
 * (see [`aliasFor`]) and a still-default name are touched.
 */
export function withDetails(content: string, files: { id: string; name: string }[], read: FileDetails[]): string | null {
  const entry = parseSecret(CERT_EXT, content);
  const before = parseDetails(entry.fields.certDetails);
  const merged = mergeDetails(before, files, read);
  const details = serializeDetails(merged);
  const alias = aliasFor(entry.fields.alias ?? "", before, merged);
  const title = files.length && isDefaultCertName(entry.title) ? titleFromFile(files[0].name) : entry.title;
  if (details === serializeDetails(before) && alias === (entry.fields.alias ?? "") && title === entry.title) return null;
  return serializeSecret({ ...entry, title, fields: { ...entry.fields, alias, certDetails: details } });
}
