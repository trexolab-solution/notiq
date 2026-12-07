import { entryExpiry as certExpiry, expiryAt, type Expiry } from "./certEntry";
import { expiryParts } from "./cardEntry";
import type { SecretEntry } from "./secretEntry";

/**
 * When a vault entry runs out: a certificate's earliest "valid until", a payment card's MM/YY, a software license's
 * "Renews or ends on". Used by Vault health and by the reminder shown after unlocking.
 */

/** The kinds that have a date to warn about. */
export const EXPIRING_KINDS = ["cert", "card", "license"] as const;
export type ExpiringKind = (typeof EXPIRING_KINDS)[number];
export const isExpiringKind = (ext: string): ext is ExpiringKind => (EXPIRING_KINDS as readonly string[]).includes(ext);

export const EXPIRING_LABEL: Record<ExpiringKind, string> = { cert: "Certificate", card: "Card", license: "License" };

/** A card is good through the last day of its expiry month: it runs out when the next month begins (local time). */
export function cardExpiryMs(expiry: string): number | null {
  const p = expiryParts(expiry);
  if (!p) return null;
  const month = Number(p.month);
  if (month < 1 || month > 12) return null;
  return new Date(Number(p.year), month, 1).getTime();
}

/**
 * A date typed by hand, as the end of that day (local time): "2027-03-31", "2027/3/31", "31.03.2027", "31/03/2027"
 * (day first, as most of the world writes it), or anything `Date` understands ("Mar 31, 2027"). Null when it isn't one.
 */
export function parseLooseDate(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const at = (y: number, m: number, d: number) => {
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d ? new Date(y, m - 1, d + 1).getTime() - 1 : null;
  };
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t);
  if (m) return at(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t);
  if (m) return at(+m[3], +m[2], +m[1]);
  if (!/[a-z]/i.test(t) || !/\d{4}/.test(t)) return null; // "3/4" or "12": too vague
  const ms = Date.parse(t);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms);
  return at(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

/** When `entry` (of kind `kind`) runs out, or null when it has no date. */
export function expiryOf(kind: string, entry: SecretEntry, now = Date.now()): Expiry | null {
  if (kind === "cert") return certExpiry(entry, now);
  const ms = kind === "card" ? cardExpiryMs(entry.fields.expiry ?? "")
    : kind === "license" ? parseLooseDate(entry.fields.renews ?? "")
    : null;
  return ms === null ? null : expiryAt(ms, now);
}

/** One line for the reminder: "2 expired and 1 expiring within 30 days". */
export function expirySummary(states: readonly Expiry["state"][]): string {
  const expired = states.filter((s) => s === "expired").length;
  const soon = states.filter((s) => s === "soon").length;
  const parts = [expired ? `${expired} expired` : "", soon ? `${soon} expiring within 30 days` : ""].filter(Boolean);
  return parts.join(" and ");
}

/** The day a reminder was last shown, so it is shown at most once a day. */
const SHOWN_KEY = "pref:expiryReminderDay";
export const todayKey = (now = new Date()) => `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
export function reminderDue(now = new Date()): boolean {
  try { return localStorage.getItem(SHOWN_KEY) !== todayKey(now); } catch { return true; }
}
export function markReminderShown(now = new Date()): void {
  try { localStorage.setItem(SHOWN_KEY, todayKey(now)); } catch { /* storage unavailable */ }
}
