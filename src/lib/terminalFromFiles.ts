import { emitTo, listen } from "@tauri-apps/api/event";
import { requestSshSession } from "./sshTerminalRequest";
import { appWin } from "./tauriWindow";
import { toast } from "./toast";
import type { SshTarget } from "./sshConnect";

/**
 * "Open this server's terminal" from a file manager that has a window of its own. The terminal panel lives in the
 * main window, so the request goes there. As everywhere, only the entry's path and the sign-in method travel; the
 * backend reads the secrets, and only while the vault is unlocked.
 */
export const OPEN_TERMINAL_EVENT = "ssh:open-in-terminal";

/** In the file manager's window. */
export function openTerminalInMainWindow({ path, auth, title }: SshTarget): void {
  emitTo("main", OPEN_TERMINAL_EVENT, { path, auth, title })
    .catch(() => { toast.error("Couldn't open the terminal in the main window."); });
}

/** In the main window: opens the terminal and comes to the front (it may be minimised or in the tray). */
export function initTerminalRequests(): () => void {
  let dead = false;
  let off: (() => void) | undefined;
  listen<Partial<SshTarget>>(OPEN_TERMINAL_EVENT, (e) => {
    const { path, auth, title } = e.payload ?? {};
    if (typeof path !== "string" || !path || (auth !== "key" && auth !== "password")) return;
    requestSshSession({ path, auth, title: typeof title === "string" && title ? title : "server" });
    void (async () => {
      try {
        await appWin?.show();
        await appWin?.unminimize();
        await appWin?.setFocus();
      } catch (err) { console.warn("terminal: couldn't bring the main window forward", err); }
    })();
  })
    .then((fn) => { if (dead) fn(); else off = fn; })
    .catch((err) => console.warn("terminal: can't take requests from other windows", err));
  return () => { dead = true; off?.(); };
}
