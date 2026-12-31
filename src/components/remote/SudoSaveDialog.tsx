import { useEffect, useState } from "react";
import { Fingerprint, ShieldCheck } from "lucide-react";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import { PasswordInput } from "../ui/PasswordInput";
import { helloStatus } from "../../lib/hello";
import type { SudoSaveAuth } from "../../lib/sftp";

interface Props {
  path: string;
  server: string;
  busy: boolean;
  onCancel: () => void;
  onApprove: (auth: SudoSaveAuth) => void;
}

export function SudoSaveDialog({ path, server, busy, onCancel, onApprove }: Props) {
  const [available, setAvailable] = useState(false);
  const [typing, setTyping] = useState(false);
  const hello = available && !typing;
  useEffect(() => {
    let mounted = true;
    void helloStatus().then(s => { if (mounted) setAvailable(s.enabled); });
    return () => { mounted = false; };
  }, []);

  return (
    <Dialog title="Save with sudo?" icon="shield" iconTone="warning" size={460}
            danger closeOnBackdrop={false} dismissable={!busy} onClose={onCancel}
            onSubmit={e => {
              e.preventDefault();
              if (busy) return;
              const fields = new FormData(e.currentTarget);
              const master = hello ? null : String(fields.get("master") ?? "");
              if (!hello && !master) return;
              e.currentTarget.reset();
              onApprove({ password: String(fields.get("sudo") ?? ""), master, hello });
            }}>
      <DialogBody message="This account needs administrator access to save this file.">
        <div className="my-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 font-mono text-xs">
          <bdi dir="ltr" className="block break-all text-[var(--color-text-muted)]">{server}</bdi>
          <bdi dir="ltr" className="mt-1 block break-all whitespace-pre-wrap">{path}</bdi>
        </div>
        {path === "/etc/ssh/sshd_config" && <p className="mb-3 text-xs text-[var(--color-warning)]">
          Notiq will check the SSH configuration before replacing it. SSH won’t restart.
        </p>}
        <label htmlFor="file-sudo" className="mb-1 block font-medium">Server sudo password</label>
        <PasswordInput id="file-sudo" name="sudo" autoComplete="off" disabled={busy} autoFocus />
        <p className="dlg-detail">Leave blank for passwordless sudo. Notiq won’t store this password.</p>
        <div className="mt-4 border-t border-[var(--color-border)] pt-3">
          {hello ? <span className="flex items-center gap-2"><Fingerprint size={16} />Verify with Windows Hello</span> : <>
            <label htmlFor="file-master" className="mb-1 block font-medium">Notiq master password</label>
            <PasswordInput id="file-master" name="master" required autoComplete="off" disabled={busy} onInput={() => setTyping(true)} />
          </>}
          <p className="dlg-detail">Notiq verifies your identity on this PC for this save only.</p>
          {available && <button type="button" className="dlg-link mt-2" disabled={busy} onClick={() => setTyping(hello)}>
            {hello ? "Use master password" : "Use Windows Hello"}
          </button>}
        </div>
      </DialogBody>
      <DialogFooter divided>
        <DialogButton cancel onClick={onCancel} disabled={busy}>Cancel</DialogButton>
        <DialogButton variant="primary" type="submit" loading={busy} loadingText="Saving…" icon={<ShieldCheck size={14} />}>Save with sudo</DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
