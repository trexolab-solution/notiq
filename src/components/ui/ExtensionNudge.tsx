import { useEffect, useState } from "react";
import { Puzzle, X } from "lucide-react";
import { Button } from "./Button";
import { useVaultStore } from "../../store/vaultStore";
import { useExtensionStatus } from "../../hooks/useExtensionStatus";
import { vaultList, VAULT_CHANGED_EVENT } from "../../lib/vault";
import { LOGIN_EXT } from "../../lib/loginEntry";
import { extensionGuide } from "../../lib/extensionGuide";
import {
  EXTENSION_NUDGE_EVENT, NUDGE_DELAY_MS, dismissExtensionNudge, nudgeEligible, readNudgeState, snoozeExtensionNudge,
} from "../../lib/extensionNudge";
import { isTauri } from "../../lib/tauriWindow";

/**
 * "Fill passwords in your browser with one click": a small card, shown once the vault is unlocked, has some logins and
 * the browser extension hasn't been seen. It waits a little after unlocking, takes no focus and blocks nothing.
 * Install opens the guide; "Remind me later" backs off 3, 7, then 30 days; "Don't ask again" stops it for good.
 *
 * Sits bottom right, below dialogs (z-50) and clear of the update card (top right).
 */
export function ExtensionNudge() {
  const exists = useVaultStore((s) => s.exists);
  const unlocked = useVaultStore((s) => s.unlocked);
  const status = useExtensionStatus({ enabled: isTauri && exists && unlocked });
  const [state, setState] = useState(readNudgeState);
  const [loginCount, setLoginCount] = useState(0);
  const [waited, setWaited] = useState(false);
  const [hidden, setHidden] = useState(false); // closed for this run

  useEffect(() => {
    const sync = () => setState(readNudgeState());
    window.addEventListener(EXTENSION_NUDGE_EVENT, sync);
    return () => window.removeEventListener(EXTENSION_NUDGE_EVENT, sync);
  }, []);

  // Count saved logins while unlocked (the listing carries each entry's type, nothing is decrypted).
  useEffect(() => {
    if (!isTauri || !exists || !unlocked) { setLoginCount(0); return; }
    let alive = true;
    const count = () => vaultList()
      .then((l) => { if (alive) setLoginCount(l.filter((i) => !i.dir && i.ext === LOGIN_EXT).length); })
      .catch(() => { /* leave the count */ });
    void count();
    window.addEventListener(VAULT_CHANGED_EVENT, count);
    return () => { alive = false; window.removeEventListener(VAULT_CHANGED_EVENT, count); };
  }, [exists, unlocked]);

  // Don't greet the user: wait after every unlock.
  useEffect(() => {
    setWaited(false);
    if (!unlocked) return;
    const t = setTimeout(() => setWaited(true), NUDGE_DELAY_MS);
    return () => clearTimeout(t);
  }, [unlocked]);

  const show = waited && !hidden && !status.loading && nudgeEligible({
    now: Date.now(), state, supported: status.supported, vaultExists: exists, unlocked, loginCount, liveLastSeen: status.lastSeenMs,
  });
  if (!show) return null;

  const install = () => { setHidden(true); extensionGuide.open(); };
  const later = () => { setHidden(true); snoozeExtensionNudge(); };

  return (
    <section aria-labelledby="ext-nudge-title" data-extension-nudge=""
             className="fixed bottom-4 right-4 z-[45] w-[21rem] max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-4 text-[var(--color-text)] shadow-[0_8px_30px_rgb(0_0_0/0.18),0_1px_3px_rgb(0_0_0/0.1)]">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] text-[var(--color-primary)]">
          <Puzzle size={18} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="ext-nudge-title" role="status" className="text-[13px] font-semibold leading-tight">Fill passwords in your browser with one click</h2>
          <p className="mt-1 text-xs leading-snug text-[var(--color-text-muted)]">
            Install the Notiq extension for logins, passkeys and 2FA codes. You approve every request here, and nothing leaves your PC.
          </p>
        </div>
        <button type="button" aria-label="Remind me later" onClick={later}
                className="-mr-1.5 -mt-1.5 shrink-0 cursor-pointer rounded-md p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-tertiary)] hover:text-[var(--color-text)]">
          <X size={14} aria-hidden />
        </button>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <Button size="sm" variant="ghost" className="h-8 px-2 text-[var(--color-text-muted)]"
                onClick={() => { setHidden(true); dismissExtensionNudge(); }}>Don't ask again</Button>
        <div className="flex items-center gap-2">
          <Button size="sm" className="h-8 px-3" onClick={later}>Remind me later</Button>
          <Button size="sm" variant="primary" className="h-8 px-3.5" onClick={install}>Install</Button>
        </div>
      </div>
    </section>
  );
}
