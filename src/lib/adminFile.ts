/**
 * Files that need administrator (root) rights, such as the hosts file. Notiq itself stays an ordinary program:
 * the backend asks the person and the system once per file, and a helper keeps that one file readable and
 * writable until Notiq closes (src-tauri/src/elevated.rs).
 */
import { invoke } from "@tauri-apps/api/core";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { create } from "zustand";

/** The person said no, to Notiq or to the system's prompt. */
export class AdminDeclined extends Error {
  constructor() { super("Administrator access was not allowed"); this.name = "AdminDeclined"; }
}

const key = (path: string) => path.replace(/\\/g, "/");

/** The files Notiq has administrator access to right now. */
export const useAdminFiles = create<{ paths: string[] }>(() => ({ paths: [] }));
export const hasAdminAccess = (path: string) => useAdminFiles.getState().paths.includes(key(path));
const remember = (path: string) =>
  useAdminFiles.setState((s) => ({ paths: s.paths.includes(key(path)) ? s.paths : [...s.paths, key(path)] }));
const forget = (path: string) => useAdminFiles.setState((s) => ({ paths: s.paths.filter((p) => p !== key(path)) }));

export async function endAdminAccess(path: string): Promise<void> {
  await invoke("elevated_revoke", { path: key(path) });
  forget(path);
}

/** True when missing rights are why `path` can't be used. False too where the backend has no such thing. */
async function needsRights(path: string, write: boolean): Promise<boolean> {
  try { return (await invoke<boolean>("elevated_needed", { path: key(path), write })) === true; }
  catch { return false; }
}

async function grant(path: string): Promise<void> {
  if (!(await invoke<boolean>("elevated_grant", { path: key(path) }))) throw new AdminDeclined();
  remember(path);
}

/** Runs a helper command; a helper that is gone is forgotten, so the next try asks again. */
async function viaHelper<T>(command: string, path: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    return await invoke<T>(command, { path: key(path), ...args });
  } catch (e) {
    if (String(e).includes("access to this file ended")) forget(path);
    throw e;
  }
}

/** Reads a text file. `ask`: offer administrator access when that is what is missing (never from a background check). */
export async function readText(path: string, ask: boolean): Promise<string> {
  try {
    return await readTextFile(path);
  } catch (e) {
    if (!hasAdminAccess(path)) {
      if (!ask || !(await needsRights(path, false))) throw e;
      await grant(path);
    }
    return new TextDecoder().decode(await viaHelper<ArrayBuffer>("elevated_read", path));
  }
}

export async function writeText(path: string, content: string): Promise<void> {
  try {
    await writeTextFile(path, content);
  } catch (e) {
    if (!hasAdminAccess(path)) {
      if (!(await needsRights(path, true))) throw e;
      await grant(path);
    }
    await viaHelper("elevated_write", path, { content });
  }
}
