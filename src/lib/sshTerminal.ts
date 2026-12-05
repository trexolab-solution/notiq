/**
 * "Use from your own terminal": a saved SSH entry used from PowerShell, scp, git or VS Code Remote-SSH. ssh.exe
 * goes through Notiq, which signs in with the saved key or password once the user allows it. Windows only; the
 * work is the backend's, these are its calls.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type ConfigState = "absent" | "added" | "outdated";

export interface SshTerminalStatus {
  /** False where the feature doesn't exist (not Windows): show nothing. */
  available: boolean;
  /** This entry is on. */
  enabled: boolean;
  /** The saved terminal name, or a suggestion while off. */
  alias: string;
  /** "" while off. */
  configBlock: string;
  configPath: string;
  configState: ConfigState;
  /** Unix ms. */
  lastConnected: number | null;
  /** Why it can't work now (no user name, PuTTY key, …). */
  problem: string | null;
}

export interface SshTerminalOverview {
  available: boolean;
  enabled: boolean;
  count: number;
}

export interface SshTerminalRequest {
  id: number;
  kind: "connect" | "trust";
  alias: string;
  title: string;
  /** user@host:port */
  target: string;
  /** The vault is locked: the user must unlock first. */
  locked: boolean;
  /** Set for "trust". */
  hostKey: { host: string; port: number; alg: string; fp: string } | null;
}

export const SSH_TERMINAL_EVENT = "ssh-terminal:changed";

export const ALIAS_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export const aliasError = (alias: string): string | null =>
  ALIAS_PATTERN.test(alias) ? null
    : "Use 1 to 63 lower-case letters, digits, dashes or underscores, starting with a letter or digit. No dots, so it can't stand in for a real host name.";

export const sshTerminalStatus = (path: string) => invoke<SshTerminalStatus>("ssh_terminal_status", { path });
export const sshTerminalEnable = (path: string, alias: string) => invoke<SshTerminalStatus>("ssh_terminal_enable", { path, alias });
export const sshTerminalDisable = (path: string) => invoke<SshTerminalStatus>("ssh_terminal_disable", { path });
export const sshTerminalConfigAdd = (path: string) => invoke<SshTerminalStatus>("ssh_terminal_config_add", { path });
export const sshTerminalConfigRemove = (path: string) => invoke<SshTerminalStatus>("ssh_terminal_config_remove", { path });
export const sshTerminalOverview = () => invoke<SshTerminalOverview>("ssh_terminal_overview");
export const sshTerminalSetEnabled = (enabled: boolean) => invoke<SshTerminalOverview>("ssh_terminal_set_enabled", { enabled });
export const sshTerminalPending = () => invoke<SshTerminalRequest | null>("ssh_terminal_pending");
export const sshTerminalAnswer = (id: number, allow: boolean, remember: boolean) =>
  invoke<void>("ssh_terminal_answer", { id, allow, remember });

/** Calls `handler` on every change the backend announces. Returns the unsubscribe. */
export function onSshTerminalChanged(handler: () => void): () => void {
  let dead = false;
  let off: (() => void) | undefined;
  try {
    void listen(SSH_TERMINAL_EVENT, () => { if (!dead) handler(); })
      .then((un) => { if (dead) un(); else off = un; })
      .catch(() => { /* not the desktop app */ });
  } catch { /* not the desktop app */ }
  return () => { dead = true; off?.(); };
}
