/**
 * Website icons for logins (Settings → Vault, off unless turned on). The backend fetches, checks and keeps them
 * sealed; a window only gets finished `data:` pictures by host, holds them in memory, and drops them at lock.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";

/** Only a picture carried in the answer is ever shown. */
const SAFE = /^data:image\/(png|jpeg|x-icon);base64,[A-Za-z0-9+/]+={0,2}$/;

interface SiteIconState {
  /** By host. */
  icons: Record<string, string>;
  /** The vault list's logins: lower-cased rel → the main website's host. */
  hosts: Record<string, string>;
  setHosts: (hosts: Record<string, string>) => void;
  /** Reads what is on this PC; with `fetch` (the main window) also asks the sites that are due. Never fails. */
  load: (fetch: boolean) => Promise<void>;
  clear: () => void;
}

/** Goes up at every clear, so an answer from before a lock is dropped. */
let session = 0;
let loading = false;

const safe = (got: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries((got ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && SAFE.test(e[1])));

export const useSiteIcons = create<SiteIconState>((set) => ({
  icons: {},
  hosts: {},
  setHosts: (hosts) => set({ hosts }),
  async load(fetch) {
    if (loading) return;
    loading = true;
    const mine = session;
    try {
      const commands = fetch && navigator.onLine !== false ? ["site_icons", "site_icons_fetch"] : ["site_icons"];
      for (const command of commands) {
        const got = await invoke(command);
        if (mine !== session) return;
        set({ icons: safe(got) });
      }
    } catch {
      // Locked, or not the desktop app: letters and symbols stay.
    } finally {
      loading = false;
    }
  },
  clear() {
    session += 1;
    loading = false; // a run from before no longer counts, so the next one isn't held back by it
    set({ icons: {}, hosts: {} });
  },
}));

// Every window that holds pictures drops them when the vault locks, whoever locked it.
try {
  void listen<{ unlocked: boolean }>("vault:state-changed", (e) => {
    if (e.payload?.unlocked === false) useSiteIcons.getState().clear();
  })?.catch(() => { /* not the desktop app */ });
} catch { /* not the desktop app */ }

export const siteIconsEnabled = () => invoke<boolean>("site_icons_enabled");

export async function setSiteIconsEnabled(enabled: boolean): Promise<void> {
  await invoke("site_icons_set", { enabled });
  if (!enabled) { session += 1; useSiteIcons.setState({ icons: {} }); }
  else void useSiteIcons.getState().load(true);
}
