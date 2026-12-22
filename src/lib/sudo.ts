/** Notiq's side of the root helper (`sudo-helper/`): following a server and answering what it asks. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface SudoSetup {
  /** What the server's /etc/notiq files hold. */
  serverId: string;
  approver: string;
  watching: boolean;
  problem: string | null;
  /** The line that sets the server up, when it can be made. */
  install: string | null;
}

export interface SudoAsk {
  key: string;
  title: string;
  target: string;
  /** Ready to read: the app has already made hidden characters visible. */
  command: string;
  folder: string;
  runAs: string;
  uid: number;
  secondsLeft: number;
}

export const sudoSetup = (path: string) => invoke<SudoSetup>("sudo_setup", { path });
export const sudoWatch = (path: string, on: boolean) => invoke<SudoSetup>("sudo_watch", { path, on });
export const sudoPending = () => invoke<SudoAsk[]>("sudo_pending");
export const sudoAnswer = (key: string, allow: boolean, password: string | null) =>
  invoke<void>("sudo_answer", { key, allow, password });

/** Calls `cb` when a request arrives or goes, or a following starts or ends. Returns the way to stop. */
export function onSudoChanged(cb: () => void): () => void {
  let off: (() => void) | undefined;
  let done = false;
  void Promise.resolve()
    .then(() => listen("sudo:changed", cb))
    .then((un) => { if (done) un(); else off = un; })
    .catch(() => { /* not the desktop app */ });
  return () => { done = true; off?.(); };
}
