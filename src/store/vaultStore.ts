import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { vaultStatus, VAULT_CHANGED_EVENT } from "../lib/vault";
import { ensureVaultDir } from "../lib/vaultDir";
import { clearAllCodeDrafts } from "../lib/codeDrafts";
import { endAllEntryEditing } from "../lib/entryUi";

export type VaultDialogMode = "setup" | "unlock" | "recover";

interface VaultUiState {
  /** A vault.json exists on this device. */
  exists: boolean;
  /** The vault key is currently held in memory. */
  unlocked: boolean;
  /** It locked (or this window was told it is locked) and hasn't been unlocked since. */
  sealed: boolean;
  /** Which dialog is open (null = none). */
  dialog: VaultDialogMode | null;
  /** The "back up your vault" dialog (onboarding / reminder). */

  refresh: () => Promise<void>;
  setUnlocked: (unlocked: boolean) => void;
  setDialog: (mode: VaultDialogMode | null) => void;
  /**
   * Resolves true once the vault is unlocked. Opens the setup / unlock dialog
   * if needed; resolves false if the user cancels.
   */
  ensureUnlocked: () => Promise<boolean>;
  /** Called by the dialog when it closes. */
  finish: (ok: boolean) => void;
}

let waiters: Array<(ok: boolean) => void> = [];

// ── Cross-window sync ─────────────────────────────────────────────────────────
// The backend emits `vault:state-changed` ({unlocked, source}) whenever a command unlocks or locks the
// vault; `source` is the label of the window that ran it. The autofill prompt window can unlock the
// vault on its own, and the main window has to follow without redoing work it did itself.

export const VAULT_STATE_EVENT = "vault:state-changed";
/** The backend ended the server sessions because the vault was swapped (`vault::SESSIONS_ENDED_EVENT`). */
export const VAULT_SESSIONS_ENDED_EVENT = "vault:sessions-ended";
/** The autofill prompt window wrote to the vault (a saved login): refresh the tree and open tabs. */
export const VAULT_ENTRIES_EVENT = "vault:entries-changed";

export interface VaultStateEvent { unlocked: boolean; source?: string }
export type VaultSyncAction = "ignore" | "unlocked" | "locked";

/**
 * What a window should do with a state event. Its own commands already updated it (`source` is
 * itself), and an event that matches what it already shows changes nothing; so there is no echo
 * and no double work.
 */
export function vaultSyncAction(ev: VaultStateEvent, local: { unlocked: boolean }, self: string): VaultSyncAction {
  if (!ev || typeof ev.unlocked !== "boolean" || ev.source === self) return "ignore";
  if (ev.unlocked && !local.unlocked) return "unlocked";
  if (!ev.unlocked && local.unlocked) return "locked";
  return "ignore";
}

/**
 * Main window only: follow unlocks done elsewhere (decrypt the open vault tabs, close an unlock
 * dialog that was waiting) and refresh after another window saved a login. Returns the unsubscribe.
 */
export function initVaultStateSync(self = "main"): () => void {
  let cancelled = false;
  const subs = [
    listen<VaultStateEvent>(VAULT_STATE_EVENT, async (e) => {
      const store = useVaultStore.getState();
      const action = vaultSyncAction(e.payload, store, self);
      if (action === "ignore") return;
      if (action === "locked") { store.setUnlocked(false); return; }
      store.setUnlocked(true);
      if (store.dialog === "unlock") store.finish(true);
      const { useAppStore } = await import("./index"); // lazy: ./index imports this module
      await useAppStore.getState().unlockVaultTabs();
    }),
    listen(VAULT_ENTRIES_EVENT, async () => {
      window.dispatchEvent(new Event(VAULT_CHANGED_EVENT));
      if (!useVaultStore.getState().unlocked) return;
      const { useAppStore } = await import("./index");
      await useAppStore.getState().refreshVaultTabs();
    }),
  ];
  subs.forEach((p) => p.catch((err) => console.warn("vault: cross-window sync unavailable", err)));
  return () => {
    if (cancelled) return;
    cancelled = true;
    subs.forEach((p) => p.then((un) => un()).catch(() => {}));
  };
}

/**
 * Whether live server sessions go behind the lock curtain. Before the status is first known nothing is locked yet.
 * After a lock only an unlock lifts it: `sealed` holds even if the vault's key file then goes missing.
 */
export const isVaultCurtained = (s: Pick<VaultUiState, "exists" | "unlocked" | "sealed">): boolean => !s.unlocked && (s.sealed || s.exists);
export const useVaultLocked = (): boolean => useVaultStore(isVaultCurtained);

/**
 * For a window that only has to know whether the vault is locked (the file manager's own window): follows every
 * lock and unlock, wherever it happens. If the state can't be read it counts as locked. Returns the unsubscribe.
 */
export function initVaultLockMirror(): () => void {
  let dead = false;
  let heard = false;
  let off: (() => void) | undefined;
  const apply = (unlocked: boolean) => {
    useVaultStore.setState({ exists: true, sealed: !unlocked });
    useVaultStore.getState().setUnlocked(unlocked);
  };
  void (async () => {
    try {
      // Listening comes first, so a lock that lands while the status is being read isn't missed.
      const un = await listen<VaultStateEvent>(VAULT_STATE_EVENT, (e) => {
        if (typeof e.payload?.unlocked !== "boolean") return;
        heard = true;
        apply(e.payload.unlocked);
      });
      if (dead) { un(); return; }
      off = un;
      const s = await vaultStatus();
      if (!dead && !heard) apply(s.unlocked);
    } catch (e) {
      console.warn("vault: couldn't follow the lock state", e);
      if (!dead) apply(false);
    }
  })();
  return () => { dead = true; off?.(); };
}

/** Unsaved secrets held in memory: recovery codes waiting in their box, and forms left in Edit mode. */
function forgetUnsaved(): void {
  clearAllCodeDrafts();
  endAllEntryEditing();
}

/** Asks the backend how the vault is. True when that is how it came out that it had locked (or is gone). */
async function readStatus(set: (s: Partial<VaultUiState>) => void, get: () => VaultUiState): Promise<boolean> {
  try {
    await ensureVaultDir(); // tells the backend where vault.nqdb lives, before any vault command
    const wasUnlocked = get().unlocked;
    const s = await vaultStatus();
    set({ exists: s.exists, unlocked: s.unlocked, ...(s.unlocked ? { sealed: false } : wasUnlocked ? { sealed: true } : {}) });
    return wasUnlocked && !s.unlocked;
  } catch (e) {
    console.warn("vault: status failed", e);
    return false;
  }
}

export const useVaultStore = create<VaultUiState>((set, get) => ({
  exists: false,
  unlocked: false,
  sealed: false,
  dialog: null,

  async refresh() {
    if (await readStatus(set, get)) forgetUnsaved();
  },

  setUnlocked(unlocked) {
    // Whichever way it locked (here, another window, the backend's auto-lock): unsaved secrets in memory go.
    if (!unlocked) forgetUnsaved();
    set((s) => (unlocked ? { unlocked, exists: true, sealed: false } : { unlocked, sealed: s.sealed || s.unlocked }));
  },

  setDialog(mode) { set({ dialog: mode }); },

  async ensureUnlocked() {
    // A save may be what asks: unsaved input is kept while the user unlocks to go on, and dropped if they don't.
    const foundLocked = await readStatus(set, get);
    const s = get();
    if (s.unlocked) return true;
    return new Promise<boolean>((resolve) => {
      waiters.push((ok) => {
        if (!ok && foundLocked) forgetUnsaved();
        resolve(ok);
      });
      set({ dialog: s.exists ? "unlock" : "setup" });
    });
  },

  finish(ok) {
    set({ dialog: null });
    const pending = waiters;
    waiters = [];
    pending.forEach((r) => r(ok));
  },
}));
