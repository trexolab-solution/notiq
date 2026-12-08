import { invoke } from "@tauri-apps/api/core";
import { APP_NAME, APP_VERSION } from "../config/app";

/**
 * The local error log (error_log.rs): uncaught errors of every window go to `error.log` in the app data folder,
 * beside the app's own crashes. Nothing is sent: "Report a bug" in Settings → About copies a report the user can read
 * and paste. A burst of the same error is written once, and at most a few entries a minute.
 */

export const readErrorLog = () => invoke<string>("error_log_read");
export const clearErrorLog = () => invoke<void>("error_log_clear");
export const ISSUES_URL = "https://github.com/trexolab-solution/notiq/issues/new";

const PER_MINUTE = 10;
let recent: number[] = [];
let last = "";

/** One readable entry for an error of any shape: its message and the top of its stack. */
export function describeError(err: unknown): string {
  if (err instanceof Error) {
    const stack = (err.stack ?? "").split("\n").filter((l) => !l.includes(err.message)).slice(0, 8).join("\n").trim();
    return `${err.name}: ${err.message}${stack ? `\n${stack}` : ""}`;
  }
  if (typeof err === "string") return err;
  try { return JSON.stringify(err).slice(0, 500); } catch { return String(err); }
}

/** Whether an entry may be written now (not the same as the last one, and under the per-minute limit). */
export function shouldLog(text: string, now: number): boolean {
  if (text === last) return false;
  recent = recent.filter((t) => now - t < 60_000);
  if (recent.length >= PER_MINUTE) return false;
  recent.push(now);
  last = text;
  return true;
}
export const resetErrorLogLimits = () => { recent = []; last = ""; };

/** Writes `err` to the log (quietly does nothing outside the app). `source` names where it happened. */
export function logError(source: string, err: unknown): void {
  const text = describeError(err);
  if (!text.trim() || !shouldLog(text, Date.now())) return;
  invoke("error_log_append", { source, text }).catch(() => { /* not in the app, or it is closing */ });
}

/** Catches what nothing else caught in this window. Call once per window. */
export function installErrorCapture(source: string): void {
  window.addEventListener("error", (e) => logError(source, e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => logError(source, e.reason));
}

/** The text "Copy report" puts on the clipboard: version, system, and the newest log entries. */
export function bugReport(log: string, ua = navigator.userAgent, maxLines = 120): string {
  const lines = log.trimEnd().split("\n");
  const tail = lines.slice(-maxLines).join("\n").trim();
  return [
    `${APP_NAME} ${APP_VERSION}`,
    `System: ${ua}`,
    "",
    "What happened, and what did you expect?",
    "",
    "",
    "Error log (newest last):",
    "```",
    tail || "(empty)",
    "```",
  ].join("\n");
}
