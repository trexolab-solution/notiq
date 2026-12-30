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
  /** ssh refuses the config because another account can change it. `fixable`: Notiq may remove that access. */
  access?: { file: string; account: string; fixable: boolean } | null;
}

export interface SshTerminalOverview {
  available: boolean;
  enabled: boolean;
  count: number;
  /** AI agents may ask to run commands. */
  agents: boolean;
  /** Servers whose agent commands run without asking. */
  auto?: string[];
  /** The path of this app, for the line that adds it to an agent. */
  exe: string;
}

export interface SshTerminalRequest {
  id: number;
  kind: "connect" | "trust" | "run";
  /** Set for "run": exactly what would run. */
  command?: string | null;
  /** The agent's own words about why. */
  reason?: string | null;
  alias: string;
  title: string;
  /** user@host:port */
  target: string;
  /** The vault is locked: the user must unlock first. */
  locked: boolean;
  /** Set for "trust". */
  hostKey: { host: string; port: number; alg: string; fp: string } | null;
  /** Which program started the connection, as Notiq found it ("PowerShell (Windows Terminal)"). Not proof. */
  program?: string | null;
  /** Full path of that program, for a tooltip. */
  programPath?: string | null;
}

export const SSH_TERMINAL_EVENT = "ssh-terminal:changed";

/** A local tunnel: a port on this PC that leads to `host:port` as the server sees it. */
export interface SshTunnelConfig {
  localPort: number;
  host: string;
  port: number;
}

export interface SshTunnelStatus {
  /** Saved settings, including tunnels that have never connected. */
  saved: SshTunnelConfig[];
  lastConnected: number | null;
  /** Whether the tunnels go on running after the vault locks (the last choice; yes at first). */
  keepOnLock: boolean;
  /** null: not running. */
  phase: "connecting" | "on" | "error" | null;
  /** What runs (or was tried) now. */
  running: SshTunnelConfig[];
  error: string | null;
  /** For each of `running`: something worth knowing about a connection through it (the server refused one). */
  notes: (string | null)[];
}

/** Tunnels one entry can have at once (the backend holds the same limit). */
export const MAX_TUNNELS_PER_ENTRY = 32;

export const SSH_TUNNEL_EVENT = "ssh-tunnel:changed";

const validPort = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535;

/** What is wrong with these tunnel settings, in words, or null. Mirrors the backend's check. */
export function tunnelProblem(c: { localPort: string; host: string; port: string }): string | null {
  const local = Number(c.localPort.trim() || NaN);
  const remote = Number(c.port.trim() || NaN);
  const host = c.host.trim().replace(/^\[|\]$/g, "");
  if (!validPort(local)) return "Enter a port for this PC, from 1 to 65535.";
  if (!host) return "Enter the host the server should connect to, for example localhost.";
  if (host.length > 255 || !/^[A-Za-z0-9._:-]+$/.test(host)) return "The host can only have letters, digits, dots, dashes and colons.";
  if (!validPort(remote)) return "Enter the server's port, from 1 to 65535.";
  return null;
}

/** What is wrong with a set of tunnels as a whole, in words, or null: none, too many, a port on this PC used twice, or a bad one. */
export function tunnelsProblem(rows: { localPort: string; host: string; port: string }[]): string | null {
  if (rows.length === 0) return "Add at least one tunnel.";
  if (rows.length > MAX_TUNNELS_PER_ENTRY) return `A server can have up to ${MAX_TUNNELS_PER_ENTRY} tunnels.`;
  for (const [i, r] of rows.entries()) {
    const p = tunnelProblem(r);
    if (p) return rows.length > 1 ? `Tunnel ${i + 1}: ${p}` : p;
  }
  const seen = new Set<string>();
  for (const r of rows) {
    const k = String(Number(r.localPort));
    if (seen.has(k)) return `Port ${k} on this PC is used by two tunnels. Give each its own.`;
    seen.add(k);
  }
  return null;
}

export const ALIAS_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export const aliasError = (alias: string): string | null =>
  ALIAS_PATTERN.test(alias) ? null
    : "Use 1 to 63 lower-case letters, digits, dashes or underscores, starting with a letter or digit. No dots, so it can't stand in for a real host name.";

export const sshTerminalStatus = (path: string) => invoke<SshTerminalStatus>("ssh_terminal_status", { path });
export const sshTerminalEnable = (path: string, alias: string) => invoke<SshTerminalStatus>("ssh_terminal_enable", { path, alias });
export const sshTerminalDisable = (path: string) => invoke<SshTerminalStatus>("ssh_terminal_disable", { path });
export const sshTerminalConfigAdd = (path: string) => invoke<SshTerminalStatus>("ssh_terminal_config_add", { path });
export const sshTerminalConfigRemove = (path: string) => invoke<SshTerminalStatus>("ssh_terminal_config_remove", { path });
export const sshTerminalFixAccess = (path: string) => invoke<SshTerminalStatus>("ssh_terminal_fix_access", { path });
export const sshTerminalOverview = () => invoke<SshTerminalOverview>("ssh_terminal_overview");
export const sshTerminalSetEnabled = (enabled: boolean) => invoke<SshTerminalOverview>("ssh_terminal_set_enabled", { enabled });
export const sshTerminalSetAgents = (enabled: boolean) => invoke<SshTerminalOverview>("ssh_terminal_set_agents", { enabled });
export const sshTerminalStopAuto = () => invoke<SshTerminalOverview>("ssh_terminal_stop_auto");
export const sshTerminalPending = () => invoke<SshTerminalRequest | null>("ssh_terminal_pending");
export const sshTerminalAnswer = (id: number, allow: boolean, remember: boolean) =>
  invoke<void>("ssh_terminal_answer", { id, allow, remember });

export const sshTunnelStatus = (path: string) => invoke<SshTunnelStatus>("ssh_tunnel_status", { path });
export const sshTunnelSave = (path: string, config: SshTunnelConfig[], keepOnLock: boolean) =>
  invoke<SshTunnelStatus>("ssh_tunnel_save", { path, config, keepOnLock });
/**
 * With no `config`, use the saved settings. Existing listeners stay open.
 * `only`: local ports to open now. Omitted means all configured ports.
 * `keepOnLock`: whether it goes on running after the vault locks; left out, the last choice is used.
 */
export const sshTunnelStart = (path: string, config?: SshTunnelConfig[], keepOnLock?: boolean, only?: number[]) =>
  invoke<SshTunnelStatus>("ssh_tunnel_start", { path, config: config ?? null, keepOnLock: keepOnLock ?? null, ...(only ? { only } : {}) });
/** Closes one running tunnel (by its port on this PC); the others go on. */
export const sshTunnelCloseOne = (path: string, localPort: number) => invoke<SshTunnelStatus>("ssh_tunnel_close_one", { path, localPort });
export const sshTunnelStop = (path: string) => invoke<SshTunnelStatus>("ssh_tunnel_stop", { path });
/** Stops it and forgets its settings. */
export const sshTunnelRemove = (path: string) => invoke<SshTunnelStatus>("ssh_tunnel_remove", { path });

/** Calls `handler` on every change the backend announces. Returns the unsubscribe. */
export function onSshTerminalChanged(handler: () => void, event: string = SSH_TERMINAL_EVENT): () => void {
  let dead = false;
  let off: (() => void) | undefined;
  try {
    void listen(event, () => { if (!dead) handler(); })
      .then((un) => { if (dead) un(); else off = un; })
      .catch(() => { /* not the desktop app */ });
  } catch { /* not the desktop app */ }
  return () => { dead = true; off?.(); };
}
