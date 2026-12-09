/** How often the app looks for a new version while it's running (it can sit in the tray for days). */
export const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Whether a background check may run now. Never while one is in flight, while a download/restart is
 * under way, or once an update is already waiting (the pill/dialog hold that Update handle).
 */
export function canAutoCheck(status: string): boolean {
  return !["checking", "downloading", "ready", "available", "staged"].includes(status);
}

// ── When the "update available" card may appear ───────────────────────────────

/** How long "Later" keeps the card away for that version (kept across restarts, so a relaunch does not nag). */
export const UPDATE_LATER_MS = 24 * 60 * 60 * 1000;
/** The card never greets a launch: it waits until the app has been open this long. */
export const NOTICE_MIN_UPTIME_MS = 45 * 1000;
const LATER_KEY = "notiq:update-later";

export interface Snooze { version: string; until: number }

export function loadSnooze(): Snooze | null {
  try {
    const v = JSON.parse(localStorage.getItem(LATER_KEY) ?? "null") as Snooze | null;
    return v && typeof v.version === "string" && Number.isFinite(v.until) ? v : null;
  } catch { return null; }
}

export function saveSnooze(s: Snooze | null): void {
  try { if (s) localStorage.setItem(LATER_KEY, JSON.stringify(s)); else localStorage.removeItem(LATER_KEY); } catch { /* private mode or full: it just asks again */ }
}

export interface NoticeInput {
  status: string;
  version: string | null;
  /** The update dialog is open: it already says everything the card would. */
  dialogOpen: boolean;
  snooze: Snooze | null;
  now: number;
  /** How long the app has been open. */
  uptimeMs: number;
  /** The window is visible and in front, and no dialog is open over the app. */
  calm: boolean;
}

/**
 * Whether the card may show now. Only for an update that waits to be downloaded or restarted into; never while it
 * downloads (the button's ring says that), over a dialog, while the window is hidden or behind another one, right
 * after launch, or after "Later" for that version (a newer version is asked about at once).
 */
export function noticeDue(i: NoticeInput): boolean {
  if ((i.status !== "available" && i.status !== "staged") || !i.version) return false;
  if (i.dialogOpen || !i.calm || i.uptimeMs < NOTICE_MIN_UPTIME_MS) return false;
  if (i.snooze && i.snooze.version === i.version && i.now < i.snooze.until) return false;
  return true;
}
