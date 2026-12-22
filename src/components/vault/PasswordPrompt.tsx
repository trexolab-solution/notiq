import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Modal } from "../ui/Modal";
import { PasswordInput } from "../ui/PasswordInput";
import { Button } from "../ui/Button";
import { vaultErrorMessage } from "../../lib/vault";
import { vaultVerifyPassword } from "../../lib/vaultBackup";

/** Asks for the master password again before something sensitive leaves the vault. `reason` says what. */
export function PasswordPrompt({ reason, onCancel, onVerified }: { reason: string; onCancel: () => void; onVerified: () => void }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !pw) { if (!pw) setError("Enter your master password"); return; }
    setBusy(true); setError(null);
    try {
      await vaultVerifyPassword(pw);
      setPw("");
      onVerified();
    } catch (err) {
      setError(vaultErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onCancel} zClassName="z-[80]">
      <form
        onSubmit={submit}
        role="dialog" aria-modal="true" aria-label="Confirm master password"
        className="w-[380px] max-w-[92vw] rounded-xl p-5 bg-[var(--color-bg-secondary)] border border-[var(--color-border)] shadow-2xl text-[var(--color-text)]"
      >
        <div className="flex items-center gap-2 mb-1">
          <ShieldCheck size={18} style={{ color: "var(--color-primary)" }} />
          <h2 className="text-sm font-semibold">Confirm your master password</h2>
        </div>
        <p className="text-xs mb-3 text-[var(--color-text-muted)]">{reason}</p>
        <PasswordInput autoFocus autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        {error && <p role="alert" className="text-xs mt-2 text-[var(--color-danger)]">{error}</p>}
        <div className="flex justify-end gap-2 mt-4">
          <Button className="settings-btn" type="button" onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} loadingText="Checking…">Continue</Button>
        </div>
      </form>
    </Modal>
  );
}
