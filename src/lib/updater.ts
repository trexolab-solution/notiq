// In-app self-update (Tauri updater plugin). A small pub/sub singleton — modeled
// on `lib/ai/activity.ts` — so the topbar pill, the Settings → About controls,
// and the update dialog all read one shared state. The actual signed download +
// install + relaunch is handled by the Tauri updater/process plugins.

import { check, type Update, type DownloadEvent } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { isTauri } from "./tauriWindow";

export type UpdaterStatus =
  | "idle"        // nothing checked yet
  | "checking"    // querying the endpoint
  | "uptodate"    // checked, already on the latest version
  | "available"   // a newer version is available
  | "downloading" // downloading in the background (the top button shows a progress ring)
  | "staged"      // downloaded and checked; installs when the person restarts
  | "installing"  // installing the downloaded update (a moment)
  | "ready"       // installed; about to relaunch
  | "error";      // last check/install failed

export interface UpdaterState {
  status: UpdaterStatus;
  version: string | null; // the available version (when status === "available")
  notes: string | null;   // release notes / body
  date: string | null;    // publish date string from the manifest
  bytesReceived?: number;
  bytesTotal?: number;
  progress: number;       // 0..1 during download
  /** The download in progress was started by Notiq itself, not by a click. */
  background: boolean;
  /** The download was asked for with a click (so a failure is shown, and the person is told when it is done). */
  byUser: boolean;
  error: string | null;
  dialogOpen: boolean;
}

type Listener = (s: UpdaterState) => void;

let state: UpdaterState = {
  status: "idle", version: null, notes: null, date: null,
  progress: 0, background: false, byUser: false, error: null, dialogOpen: false,
};

// The Update handle returned by check(); reused by install() after the user
// chooses to update (e.g. from the topbar pill, some time after the check).
let pending: Update | null = null;
const listeners = new Set<Listener>();

function set(patch: Partial<UpdaterState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l(state));
}

/** A download callback that keeps `progress` up to date. */
function progressOf(): (event: DownloadEvent) => void {
  let total = 0;
  let downloaded = 0;
  return (event) => {
    switch (event.event) {
      case "Started":
        total = event.data.contentLength ?? 0;
        set({bytesReceived:0,bytesTotal:total});
        break;
      case "Progress":
        downloaded += event.data.chunkLength ?? 0;
        set({ bytesReceived:downloaded, progress: total > 0 ? Math.min(1, downloaded / total) : 0 });
        break;
      case "Finished":
        set({ progress: 1 });
        break;
    }
  };
}

export const updater = {
  getState: (): UpdaterState => state,

  subscribe(l: Listener): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
  },

  /**
   * Check the configured endpoint for a newer version. Safe to call anywhere —
   * it no-ops outside Tauri and while a check/download is already running.
   * `silent` (used by the startup check) keeps it from being noisy: callers can
   * inspect the resolved status instead of showing "up to date"/error toasts.
   */
  async check({ silent = false }: { silent?: boolean } = {}): Promise<UpdaterStatus> {
    void silent; // semantics live at the call site; kept for clarity/JSDoc
    // Dev builds never self-update: they could replace the installed app with a release build.
    if (!isTauri || import.meta.env.DEV) return state.status;
    if (state.status === "checking" || state.status === "downloading") return state.status;
    set({ status: "checking", error: null });
    try {
      const update = await check();
      if (update) {
        pending = update;
        set({
          status: "available",
          version: update.version,
          notes: update.body ?? null,
          date: update.date ?? null,
        });
      } else {
        pending = null;
        set({ status: "uptodate" });
      }
    } catch (e) {
      set({ status: "error", error: mapUpdaterError(e) });
    }
    return state.status;
  },

  /**
   * Download the pending update in the background and keep it for "Restart to update". Nothing is installed and
   * the app isn't touched; the person keeps working while the top button shows the progress. `byUser`: a click asked
   * for it, so a failure is said out loud (the update stays available to try again); an automatic one is quiet.
   */
  async download({ byUser = false }: { byUser?: boolean } = {}): Promise<void> {
    if (!isTauri || import.meta.env.DEV || !pending) return;
    if (state.status !== "available") return;
    set({ status: "downloading", bytesReceived:0, bytesTotal:0, background: !byUser, byUser, progress: 0, error: null });
    try {
      await pending.download(progressOf());
      set({ status: "staged", background: false, progress: 1 });
    } catch (e) {
      set({ status: "available", background: false, byUser: false, progress: 0, error: byUser ? mapUpdaterError(e) : null });
    }
  },

  /**
   * Install the downloaded update, then relaunch. When it is not downloaded yet this starts the background download
   * instead (nothing is installed until the person restarts), so no click ever freezes the app on a download.
   */
  async install(): Promise<void> {
    if (!isTauri || import.meta.env.DEV || !pending) return;
    if (state.status === "downloading" || state.status === "installing") return;
    if (state.status !== "staged") { await updater.download({ byUser: true }); return; }
    set({ status: "installing", progress: 1, error: null });
    try {
      await pending.install();
      set({ status: "ready" });
      await relaunch(); // boots into the freshly installed version
    } catch (e) {
      // The update stays downloaded; "Try again" installs it again.
      set({ status: "staged", error: mapUpdaterError(e) });
    }
  },

  /** Relaunch into the installed update (used if the auto-relaunch was deferred). */
  async relaunchApp(): Promise<void> {
    if (isTauri) await relaunch();
  },

  openDialog() { set({ dialogOpen: true }); },
  closeDialog() { set({ dialogOpen: false }); },
};

/** Map a raw updater/transport error to a short, friendly message. */
export function mapUpdaterError(raw: unknown): string {
  const msg = raw instanceof Error ? raw.message : String(raw ?? "");
  if (/network|timeout|dns|connect|fetch|reqwest|sending request/i.test(msg))
    return "Couldn't reach the update server — check your internet connection.";
  if (/signature|verify|pubkey|public key|minisign/i.test(msg))
    return "Update signature couldn't be verified.";
  if (/40[0-9]|not found|no release/i.test(msg))
    return "No update is available right now.";
  return msg ? `Update error: ${msg}` : "Update check failed.";
}
