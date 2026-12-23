/** Notiq's side of the root helper (`sudo-helper/`): following a server and answering what it asks. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface SudoSetup {
  /** What the server's /etc/notiq files hold. */
  serverId: string;
  approver: string;
  watching: boolean;
  /** The server's helper is older than this Notiq's. */
  /** The helper has been heard from, or put there from here. */
  installed: boolean;
  outdated: boolean;
  /** What tells this computer apart on another one's screen. */
  code: string;
  problem: string | null;
  /** The line that sets the server up, when it can be made. */
  install: string | null;
  /** One command that downloads, checks and installs; only a release build has it. */
  download: string | null;
  /** The line that takes the helper off again. */
  removal: string | null;
  /** The entry's user, and whether a password is saved with it. */
  login: string;
  passwordSaved: boolean;
  /** What may run again without asking. */
  auto: { command: string; runsLeft: number; secondsLeft: number }[];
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
  /** The user's name on the server; empty when it has none. */
  user: string;
  /** The requester's own words, checked by nobody. */
  reason: string;
  /** Seconds since 1970 UTC, by the server's clock. */
  askedAt: number;
  secondsLeft: number;
  /** Runs a shell or interpreter: what that reaches is not checked. */
  script: boolean;
  /** A script the server read and will run, as it read it. */
  content: string | null;
  /** True: the helper update Notiq asked for. False: something that only looks like it. Null: neither. */
  update: boolean | null;
  /** A change to which computers may approve. */
  approver: { add: boolean; name: string; code: string; this: boolean } | null;
  /** It may change who approves, though not in the words Notiq uses. */
  touches: boolean;
}

export const sudoSetup = (path: string) => invoke<SudoSetup>("sudo_setup", { path });
export const sudoWatch = (path: string, on: boolean) => invoke<SudoSetup>("sudo_watch", { path, on });
export const sudoPending = () => invoke<SudoAsk[]>("sudo_pending");
export const sudoAnswer = (key: string, allow: boolean, password: string | null, remember = false, hello = false) =>
  invoke<void>("sudo_answer", { key, allow, password, remember, hello });
export interface SudoRecord {
  /** Seconds since 1970 UTC. */
  at: number;
  command: string;
  folder: string;
  user: string;
  decision: "approved" | "denied" | "automatic";
  script: string | null;
}

export const sudoHistory = (path: string) => invoke<SudoRecord[]>("sudo_history", { path });
/** Resolves with what the server printed. An empty password means the one saved with the entry. */
/** What the installer writes for AI agents when asked to; a test holds it to install.sh. */
export const AGENT_NOTE = `## Root commands (Notiq)
Do not use sudo here and never ask for a password. For anything that needs root, run:
    cd / && notiq-run --reason "why, in simple words" -- /full/path/program arguments
For pipes or several commands: cd / && notiq-run --reason "..." -- /bin/sh -c '...'
The user approves or denies it on their own computer; wait up to 2 minutes. Exit code 126 means refused: do not retry.`;
export const sudoInstall = (path: string, password: string, master: string, hello: boolean, tell: boolean) =>
  invoke<string>("sudo_install", { path, password: password || null, master: master || null, hello, tell });
export const sudoRemove = (path: string, password: string, master: string, hello: boolean) =>
  invoke<string>("sudo_remove", { path, password: password || null, master: master || null, hello });
/** Resolves with what the server printed, once the update was approved and ran. */
export const sudoUpdate = (path: string) => invoke<string>("sudo_update", { path });
export interface SudoDevice {
  key: string;
  name: string;
  code: string;
  this: boolean;
}

export const sudoDevices = (path: string) => invoke<SudoDevice[]>("sudo_devices", { path });
/** Null adds this computer. Resolves once a computer that already approves has said yes. */
export const sudoDeviceChange = (path: string, remove: string | null) => invoke<string>("sudo_device_change", { path, remove });
export const sudoStopAuto = (path: string) => invoke<SudoSetup>("sudo_stop_auto", { path });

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
