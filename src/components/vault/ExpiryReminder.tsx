import { useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { VaultHealthDialog } from "./VaultHealthDialog";
import { useVaultStore } from "../../store/vaultStore";
import { healthDialog } from "../../lib/healthDialog";
import { entriesNeedingAttention } from "../../lib/vaultHealth";
import { EXPIRING_LABEL, expirySummary, markReminderShown, reminderDue } from "../../lib/entryExpiry";
import { expiryText } from "../../lib/certEntry";
import { toast } from "../../lib/toast";

/** How long after unlocking the vault is looked through (the unlock itself comes first). */
export const REMINDER_DELAY_MS = 4000;
export const REMINDER_ID = "expiry-reminder";
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * After the vault is unlocked, at most once a day: when a certificate, card or license has expired or expires within
 * 30 days, a notification says so, with "Review" opening Vault health. Also hosts Vault health when it is opened
 * from outside the vault sidebar. Nothing leaves this computer.
 */
export function ExpiryReminder() {
  const unlocked = useVaultStore((s) => s.unlocked);
  const open = useSyncExternalStore(healthDialog.subscribe, healthDialog.isOpen, healthDialog.isOpen);

  useEffect(() => {
    if (!unlocked || !reminderDue()) return;
    let gone = false;
    const t = setTimeout(() => {
      void (async () => {
        try {
          const found = await entriesNeedingAttention(() => !gone && useVaultStore.getState().unlocked);
          if (gone) return;
          markReminderShown();
          if (!found.length) return;
          const first = found[0];
          toast.warning(found.length === 1
            ? `${first.title}: ${expiryText(first.expiry).replace(/^./, (c) => c.toLowerCase())}.`
            : `${upperFirst(expirySummary(found.map((f) => f.expiry.state)))} in your vault.`, {
            id: REMINDER_ID,
            title: found.length === 1 ? `${EXPIRING_LABEL[first.kind]} needs attention` : "Renew before it's too late",
            source: "Vault",
            duration: 0,
            detail: found.length > 1 ? found.slice(0, 8).map((f) => `${f.title} (${EXPIRING_LABEL[f.kind]}): ${expiryText(f.expiry)}`).join("\n") : undefined,
            actions: [{ label: "Review", primary: true, onClick: () => { toast.dismiss(REMINDER_ID); healthDialog.open(); } }],
          });
        } catch { /* locked meanwhile, or no vault: try again next unlock */ }
      })();
    }, REMINDER_DELAY_MS);
    return () => { gone = true; clearTimeout(t); };
  }, [unlocked]);

  useEffect(() => { if (!unlocked) healthDialog.close(); }, [unlocked]);

  return open && unlocked ? createPortal(<VaultHealthDialog onClose={() => healthDialog.close()} />, document.body) : null;
}
