import { Lock } from "lucide-react";
import { Dialog, DialogBody, DialogFooter } from "../ui/Dialog";
import { useVaultUnlock } from "../vault/unlock/useVaultUnlock";
import { VaultUnlockActions, VaultUnlockBody } from "../vault/unlock/VaultUnlockForm";

/**
 * Unlocking from the file manager's own window: the same step as everywhere else (master password or Windows Hello,
 * with the same lockout). The main window follows through the backend's vault state event. A forgotten password is
 * dealt with in the main window.
 */
export function FilesWindowUnlockDialog({ onClose }: { onClose: () => void }) {
  // The window's own state is not set here: only the backend's event lifts the curtain, so a window that can't hear
  // the next lock never leaves it.
  const u = useVaultUnlock({ onUnlocked: onClose });
  return (
    <Dialog onClose={onClose} zClassName="z-[90]" size="sm" onSubmit={u.submit} title="Unlock vault" icon={<Lock size={16} />}>
      <DialogBody>
        <VaultUnlockBody u={u} purpose="use this file manager again" idPrefix="files-unlock" />
      </DialogBody>
      <DialogFooter>
        <VaultUnlockActions u={u} onCancel={onClose} submitLabel="Unlock" />
      </DialogFooter>
    </Dialog>
  );
}
