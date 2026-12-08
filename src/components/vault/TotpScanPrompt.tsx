import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import { useVaultStore } from "../../store/vaultStore";
import { findLogins, saveCandidateLabel, type LoginMatch } from "../../lib/autofill";
import { otpauthLabel, saveScannedTotp, type ScannedTotp } from "../../lib/totpScan";
import { vaultErrorMessage } from "../../lib/vault";
import { toast } from "../../lib/toast";

/** Event the backend sends when the extension's "Scan QR code" found a 2FA code (autofill_scan.rs). */
export const TOTP_ADD_EVENT = "autofill:totp-add";
const NEW = -1;

/**
 * "Add 2FA code?": asked in Notiq after the browser extension scanned a 2FA QR code on a page. The user picks a
 * saved login for that site (its 2FA key is set) or a new login. Nothing is saved without a click here.
 */
export function TotpScanPrompt() {
  const [scan, setScan] = useState<ScannedTotp | null>(null);
  const [logins, setLogins] = useState<LoginMatch[]>([]);
  const [pick, setPick] = useState(NEW);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);

  useEffect(() => {
    const un = listen<ScannedTotp>(TOTP_ADD_EVENT, async (e) => {
      const s = e.payload;
      if (active.current || typeof s?.uri !== "string" || typeof s.host !== "string") return;
      active.current = true;
      try {
        if (!(await useVaultStore.getState().ensureUnlocked())) { active.current = false; return; }
        const found = s.host ? await findLogins(s.host) : [];
        setLogins(found);
        // A login without a 2FA key yet is the likely one.
        const first = found.findIndex((m) => !m.entry.totp);
        setPick(found.length ? (first >= 0 ? first : 0) : NEW);
        setScan(s);
      } catch (err) {
        toast.error(vaultErrorMessage(err));
        active.current = false;
      }
    });
    return () => { void un.then((f) => f()); };
  }, []);

  if (!scan) return null;
  const { issuer, account } = otpauthLabel(scan.uri);
  const close = () => { setScan(null); active.current = false; };
  const target = pick === NEW ? null : logins[pick] ?? null;
  const save = async () => {
    setBusy(true);
    try {
      const r = await saveScannedTotp(scan, target);
      toast.success(r === "added" ? `2FA code added to “${saveCandidateLabel(target!, logins)}”` : "Saved as a new login with its 2FA code");
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : vaultErrorMessage(err));
    } finally { setBusy(false); }
  };

  const row = "flex items-start gap-2.5 rounded-md border px-3 py-2 cursor-pointer text-sm";
  const on = "border-[var(--color-primary)] bg-[var(--color-primary)]/10";
  const off = "border-[var(--color-border)] hover:bg-[var(--color-bg-tertiary)]";
  return (
    <Dialog onClose={close} size="md" title="Add 2FA code?" icon="shield" data-testid="totp-scan-prompt">
      <DialogBody>
        <div className="flex flex-col gap-3">
          <p className="text-sm text-[var(--color-text-muted)]">
            The browser extension found a 2FA QR code{scan.host ? <> on <span className="font-medium text-[var(--color-text)]">{scan.host}</span></> : null}
            {issuer || account ? <> for <span className="font-medium text-[var(--color-text)]">{[issuer, account].filter(Boolean).join(" · ")}</span></> : null}.
            Choose where to keep it.
          </p>
          <div role="radiogroup" aria-label="Save the 2FA code to" className="flex flex-col gap-1.5 max-h-64 overflow-auto">
            {logins.map((m, i) => (
              <label key={m.path} className={`${row} ${pick === i ? on : off}`}>
                <input type="radio" name="totp-target" checked={pick === i} onChange={() => setPick(i)} className="mt-1" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{saveCandidateLabel(m, logins)}</span>
                  <span className="block truncate text-xs text-[var(--color-text-muted)]">
                    {m.entry.username || "No username"}{m.entry.totp ? " · replaces its 2FA key" : ""}
                  </span>
                </span>
              </label>
            ))}
            <label className={`${row} ${pick === NEW ? on : off}`}>
              <input type="radio" name="totp-target" checked={pick === NEW} onChange={() => setPick(NEW)} className="mt-1" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">New login</span>
                <span className="block truncate text-xs text-[var(--color-text-muted)]">In Logins, named “{issuer || scan.host || "2FA"}”</span>
              </span>
            </label>
          </div>
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogButton cancel onClick={close}>Cancel</DialogButton>
        <DialogButton variant="primary" loading={busy} onClick={() => void save()}>{target ? "Add to login" : "Create login"}</DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
