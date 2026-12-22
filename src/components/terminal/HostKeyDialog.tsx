import { Dialog, DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import type { UnknownHost } from "../../lib/sftp";

/** The terminal's "the server's key has changed" question, as a dialog. The answer is typed into the terminal. */
export function HostKeyDialog({ host, onAnswer }: { host: UnknownHost; onAnswer: (replace: boolean) => void }) {
  const keys: [string, string][] = [["Saved key", host.old ?? ""], ["New key", host.fp]];
  return (
    <Dialog role="alertdialog" size="sm" icon="shield" zClassName="z-[96000]" title="This server's key has changed"
            onClose={() => onAnswer(false)} closeOnBackdrop={false} defaultFocus="cancel">
      <DialogBody
        message={`${host.host}, port ${host.port}, sent a key that is not the one saved for it.`}
        detail="That happens when a server is reinstalled, and also when someone is intercepting the connection. Replace the saved key only if the new fingerprint is your server's.">
        {keys.map(([label, fp]) => (
          <div key={label}>
            <p className="text-xs text-[var(--color-text-muted)]">{label} ({host.alg})</p>
            <code className="block break-all rounded-md bg-[var(--color-bg-tertiary)] px-2 py-1 font-mono text-xs">{fp}</code>
          </div>
        ))}
      </DialogBody>
      <DialogFooter>
        <DialogButton cancel onClick={() => onAnswer(false)}>Keep saved key</DialogButton>
        <DialogButton variant="primary" onClick={() => onAnswer(true)}>Replace and connect</DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
