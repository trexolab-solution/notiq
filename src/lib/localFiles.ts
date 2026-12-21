import { invoke } from "@tauri-apps/api/core";
import { joinRemote, sftpList, type RemoteEntry } from "./sftp";

/**
 * This computer's folders for the file manager's two-pane view, and "Sync to server": what in a folder here is new
 * or changed compared with a folder on the server, uploaded without deleting anything there.
 */

export interface LocalEntry { name: string; kind: "dir" | "file" | "other"; size: number; mtime: number | null; hidden: boolean }
export interface LocalListing { path: string; parent: string | null; entries: LocalEntry[] }

export const localList = (path: string) => invoke<LocalListing>("local_list", { path });
/** Moves (or copies) items, given as full paths, into a folder on this PC. Nothing is replaced. */
export const localTransfer = (items: string[], dest: string, copy: boolean) => invoke<void>("local_transfer", { items, dest, copy });
export const localRoots = () => invoke<string[]>("local_roots");
export const localHome = () => invoke<string>("local_home");

/** `dir` and `name` joined with the separator `dir` already uses. */
export function joinLocal(dir: string, name: string): string {
  const sep = dir.includes("\\") || /^[A-Za-z]:$/.test(dir) ? "\\" : "/";
  return dir.endsWith("\\") || dir.endsWith("/") ? dir + name : dir + sep + name;
}

/** One thing "Sync to server" will upload. */
export type SyncItem =
  | { kind: "new-dir"; rel: string; local: string; remote: string }
  | { kind: "new-file" | "changed-file"; rel: string; local: string; remote: string; size: number };

export interface SyncPlan { items: SyncItem[]; bytes: number; same: number; truncated: boolean }

/** Seconds a file here may be newer than the server's copy before it counts as changed (clocks and copy times differ). */
const SLACK = 2;
const MAX_FILES = 5000;
const MAX_DEPTH = 24;

/**
 * Whether the file here differs from the server's: a different size, or modified later here. A copy that is the same
 * size but older here is left alone (the server's is likely the newer edit).
 */
export function fileChanged(local: { size: number; mtime: number | null }, remote: { size: number; mtime: number | null }): boolean {
  if (local.size !== remote.size) return true;
  return local.mtime != null && remote.mtime != null && local.mtime > remote.mtime + SLACK;
}

/**
 * Compares `localDir` with `remoteDir`, folder by folder: a folder missing on the server is uploaded whole, a file
 * missing or changed is uploaded on its own. Hidden items are skipped unless `includeHidden`. Nothing is deleted.
 * `list*` are injectable for tests.
 */
export async function planSync(
  localDir: string, remoteDir: string,
  opts: { includeHidden?: boolean; listLocal?: (p: string) => Promise<LocalListing>; listRemote?: (p: string) => Promise<RemoteEntry[]> } = {},
): Promise<SyncPlan> {
  const listLocal = opts.listLocal ?? localList;
  const listRemote = opts.listRemote;
  if (!listRemote) throw new Error("listRemote is required");
  const plan: SyncPlan = { items: [], bytes: 0, same: 0, truncated: false };
  let files = 0;
  const walk = async (local: string, remote: string, rel: string, depth: number) => {
    if (depth > MAX_DEPTH || plan.truncated) return;
    const [here, there] = await Promise.all([listLocal(local), listRemote(remote)]);
    const theirs = new Map(there.map((e) => [e.name, e]));
    const mine = here.entries.filter((e) => e.kind !== "other" && (opts.includeHidden || !e.hidden)).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of mine) {
      if (files >= MAX_FILES) { plan.truncated = true; return; }
      const r = theirs.get(e.name);
      const item = { rel: rel ? `${rel}/${e.name}` : e.name, local: joinLocal(local, e.name), remote: joinRemote(remote, e.name) };
      if (e.kind === "dir") {
        if (!r) { plan.items.push({ kind: "new-dir", ...item }); files++; }
        else if (r.kind === "dir") await walk(item.local, item.remote, item.rel, depth + 1);
        continue;
      }
      files++;
      if (!r) { plan.items.push({ kind: "new-file", ...item, size: e.size }); plan.bytes += e.size; }
      else if (r.kind === "file" && fileChanged(e, r)) { plan.items.push({ kind: "changed-file", ...item, size: e.size }); plan.bytes += e.size; }
      else plan.same++;
    }
  };
  await walk(localDir, remoteDir, "", 0);
  return plan;
}

/** The server's listing of a folder, for `planSync`. */
export const remoteLister = (session: number) => async (p: string) => (await sftpList(session, p)).entries;
