import { invoke } from "@tauri-apps/api/core";
import type { SshTarget } from "./sshConnect";
import type { TerminalLayout } from "../types";
import { toast } from "./toast";

type FilePlace = { dir: string; name?: string };
type Group = { active: number; panes: { size: number; ssh?: SshTarget }[] };
export type Snapshot = {
  files: (SshTarget & Partial<FilePlace>)[];
  terminal: { groups: Group[]; active: number; layout: TerminalLayout; height: number; width: number };
};
const key = "workspace.restore.v1";
export const rememberWorkspace = () => localStorage.getItem(key) === "yes";
export const workspaceEvent = "notiq-workspace-change";
export const restoreEvent = "notiq-restore-terminals";
export const rememberEvent = "notiq-remember-workspace";
const places = new Map<string, FilePlace>();
const reopen = new Map<string, FilePlace>();
export const serverKey = (s: Pick<SshTarget, "path" | "auth">) => JSON.stringify([s.path, s.auth]);
export function filePlace(server: string, place?: FilePlace) {
  if (place) places.set(server, place);
  else places.delete(server);
  window.dispatchEvent(new Event(workspaceEvent));
}
export function resumeFile(s: SshTarget) {
  return reopen.get(serverKey(s));
}
export function resumed(s: SshTarget) {
  reopen.delete(serverKey(s));
}

let terminals: Pick<Snapshot["terminal"], "groups" | "active"> = { groups: [], active: 0 };
export function recordPanes(groups: Group[], active: number) {
  terminals = { groups, active };
  window.dispatchEvent(new Event(workspaceEvent));
}
export function snapshot(
  files: SshTarget[],
  layout: TerminalLayout,
  height: number,
  width: number,
  open: boolean,
): Snapshot {
  return {
    files: files.map((t) => ({ ...t, ...places.get(serverKey(t)) })),
    terminal: { layout, height, width, ...(open ? terminals : { groups: [], active: 0 }) },
  };
}
export let pendingTerminal: Snapshot["terminal"] | undefined;
export function takeLayout() {
  const t = pendingTerminal;
  pendingTerminal = undefined;
  return t;
}
export function resume(s: Snapshot, open: (t: SshTarget) => void) {
  for (const { dir, name, ...target } of s.files) {
    if (dir) reopen.set(serverKey(target), { dir, name });
    open(target);
  }
  if (s.terminal.groups.length) {
    pendingTerminal = s.terminal;
    window.dispatchEvent(new Event(restoreEvent));
  }
}
export const readWorkspace = async (): Promise<Snapshot | null> => {
  const data = await invoke<string>("private_workspace");
  return data ? JSON.parse(data) : null;
};
let chain = Promise.resolve();
export function saveWorkspace(s: Snapshot | null) {
  const value = s ? JSON.stringify(s) : "";
  chain = chain
    .then(() => invoke<void>("private_workspace", { value }))
    .catch(() => {
      toast.error("Could not save the workspace. Unlock your vault and try again.", { id: "workspace-save" });
    });
  return chain;
}
export function setRemember(enable: boolean) {
  localStorage.setItem(key, enable ? "yes" : "no");
  if (!enable) {
    reopen.clear();
    pendingTerminal = undefined;
    void saveWorkspace(null);
  }
  window.dispatchEvent(new Event(rememberEvent));
}
