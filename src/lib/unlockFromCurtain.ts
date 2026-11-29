import { useAppStore } from "../store";
import { useVaultStore } from "../store/vaultStore";

/** The main window's "Unlock" on a lock curtain: the usual unlock dialog, then the open vault tabs come back too. */
export async function unlockFromCurtain(): Promise<void> {
  if (await useVaultStore.getState().ensureUnlocked()) await useAppStore.getState().unlockVaultTabs();
}
