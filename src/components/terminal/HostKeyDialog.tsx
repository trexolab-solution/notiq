import { Dialog, DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import type { UnknownHost } from "../../lib/sftp";

/** The terminal's question about a server's key (a first one, or one that changed) as a dialog. The answer is typed
 *  into the terminal. */
export function HostKeyDialog({ host, onAnswer }: { host: UnknownHost; onAnswer: (replace: boolean) => void }) {
  const changed = !!host.old;
  const keys: [string, string][] = host.old ? [["Saved key", host.old], ["New key", host.fp]] : [["Server key", host.fp]];
  return (
    <Dialog role="alertdialog" size="sm" icon="shield" zClassName="z-[96000]" title={changed ? "This server's key has changed" : "Trust this server?"}
            onClose={() => onAnswer(false)} closeOnBackdrop={false} defaultFocus="cancel">
      <DialogBody
        message={changed ? `${host.host}, port ${host.port}, sent a key that is not the one saved for it.`
          : `This is the first time Notiq connects to ${host.host}, port ${host.port}.`}
        detail={changed ? "That happens when a server is reinstalled, and also when someone is intercepting the connection. Replace the saved key only if the new fingerprint is your server's."
          : "Trust it only if this fingerprint is your server's; otherwise someone could be posing as the server to get your sign-in."}>
        {keys.map(([label, fp]) => (
          <div key={label}>
            <p className="text-xs text-[var(--color-text-muted)]">{label} ({host.alg})</p>
            <code className="block break-all rounded-md bg-[var(--color-bg-tertiary)] px-2 py-1 font-mono text-xs">{fp}</code>
          </div>
        ))}
      </DialogBody>
      <DialogFooter>
        <DialogButton cancel onClick={() => onAnswer(false)}>{changed ? "Keep saved key" : "Don't trust"}</DialogButton>
        <DialogButton variant="primary" onClick={() => onAnswer(true)}>{changed ? "Replace and connect" : "Trust and connect"}</DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
