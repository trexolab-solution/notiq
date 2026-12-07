/**
 * When to nudge the user to install the browser extension, and how "Remind me later" backs off.
 * Pure logic first, then tiny localStorage helpers (the same `pref:` convention as the backup reminder).
 */

const DAY = 24 * 60 * 60 * 1000;

/** The extension counts as installed while it was seen within this window (it only talks to Notiq when a page asks). */
export const CONNECTED_WINDOW_DAYS = 14;
/** Days to stay quiet after each "Remind me later": 3, then 7, then 30 (and 30 from then on). */
export const SNOOZE_STEPS_DAYS = [3, 7, 30] as const;
/** Fewest saved logins before the nudge is worth showing. */
export const MIN_LOGINS = 2;
/** After the vault unlocks, wait this long so the card never greets the user. */
export const NUDGE_DELAY_MS = 25_000;

export interface NudgeState {
  /** How many times "Remind me later" was used. */
  snoozes: number;
  snoozedUntil: number | null;
  /** "Don't ask again". */
  dismissed: boolean;
  /** Persisted copy of the newest "extension last seen" time (Notiq itself only remembers it until it quits). */
  lastSeen: number | null;
}

export const EMPTY_NUDGE_STATE: NudgeState = { snoozes: 0, snoozedUntil: null, dismissed: false, lastSeen: null };

/** True when the extension was seen within the connected window. */
export function isExtensionConnected(lastSeen: number | null | undefined, now: number): boolean {
  return typeof lastSeen === "number" && lastSeen > 0 && now - lastSeen <= CONNECTED_WINDOW_DAYS * DAY;
}

/** Days the n-th snooze (0-based) lasts. */
export const snoozeDays = (snoozesSoFar: number): number =>
  SNOOZE_STEPS_DAYS[Math.min(Math.max(0, Math.floor(snoozesSoFar)), SNOOZE_STEPS_DAYS.length - 1)];

/** State after "Remind me later". */
export function snoozeNudge(s: NudgeState, now: number): NudgeState {
  return { ...s, snoozes: s.snoozes + 1, snoozedUntil: now + snoozeDays(s.snoozes) * DAY };
}

/** State after "Don't ask again". */
export const dismissNudge = (s: NudgeState): NudgeState => ({ ...s, dismissed: true });

/** Keeps the newest last-seen time. */
export function withLastSeen(s: NudgeState, seen: number | null | undefined): NudgeState {
  if (typeof seen !== "number" || !(seen > 0) || (s.lastSeen !== null && s.lastSeen >= seen)) return s;
  return { ...s, lastSeen: seen };
}

export interface NudgeInput {
  now: number;
  state: NudgeState;
  /** Browser autofill works on this platform. */
  supported: boolean;
  vaultExists: boolean;
  unlocked: boolean;
  loginCount: number;
  /** "Extension last seen" as reported by the app right now (null: not since Notiq started). */
  liveLastSeen: number | null;
}

/** Whether the install card should be on screen now. */
export function nudgeEligible(i: NudgeInput): boolean {
  if (i.state.dismissed || !i.supported || !i.vaultExists || !i.unlocked) return false;
  if (i.loginCount < MIN_LOGINS) return false;
  if (isExtensionConnected(i.liveLastSeen, i.now) || isExtensionConnected(i.state.lastSeen, i.now)) return false;
  if (i.state.snoozedUntil !== null && i.now < i.state.snoozedUntil) return false;
  return true;
}

// ─── storage ─────────────────────────────────────────────────────────────────

const KEY = "pref:extensionNudge";
/** Fired when the stored state changes, so the card, Settings and the guide stay in sync. */
export const EXTENSION_NUDGE_EVENT = "extension-nudge:changed";

const posNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

export function readNudgeState(): NudgeState {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return EMPTY_NUDGE_STATE;
    const o = JSON.parse(raw) as Partial<NudgeState> | null;
    if (!o || typeof o !== "object") return EMPTY_NUDGE_STATE;
    return {
      snoozes: typeof o.snoozes === "number" && o.snoozes > 0 ? Math.floor(o.snoozes) : 0,
      snoozedUntil: posNum(o.snoozedUntil),
      dismissed: o.dismissed === true,
      lastSeen: posNum(o.lastSeen),
    };
  } catch { return EMPTY_NUDGE_STATE; }
}

export function writeNudgeState(s: NudgeState): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
  try { window.dispatchEvent(new Event(EXTENSION_NUDGE_EVENT)); } catch { /* no window */ }
}

export const snoozeExtensionNudge = (now = Date.now()) => writeNudgeState(snoozeNudge(readNudgeState(), now));
export const dismissExtensionNudge = () => writeNudgeState(dismissNudge(readNudgeState()));
/** Remembers the newest sighting; only writes when it moved forward. */
export function recordExtensionSeen(seen: number | null | undefined): void {
  const cur = readNudgeState();
  const next = withLastSeen(cur, seen);
  if (next !== cur) writeNudgeState(next);
}
/** Lets the user be asked again (used by the manual entry point after "Don't ask again"). */
export const resetExtensionNudge = () => writeNudgeState({ ...readNudgeState(), snoozes: 0, snoozedUntil: null, dismissed: false });
