import { useState } from "react";
import type { FormEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Network, RefreshCw } from "lucide-react";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "../Dialog";
import { Input } from "../Input";
import { PasswordInput } from "../PasswordInput";
import { Button } from "../Button";
import { RadioCards } from "../RadioCards";
import { toast } from "../../../lib/toast";
import { DEFAULT_SHARE_USER, generateSharePassword, loginProblem, shareErrorMessage, shareMode, useShareStore } from "../../../lib/webdavShare";

const CONNECTIONS = [
  { value: "http", title: "HTTP", description: "Not encrypted. Anyone on the same Wi-Fi can read the password and the files." },
  { value: "https", title: "HTTPS", description: "Encrypted, with a self-signed certificate. The phone warns once: compare the fingerprint before you continue." },
] as const;

// Folder, user name and password are equal boxes; the button beside the folder matches it in height and look.
const FIELD = "h-9";
const BESIDE = "h-9 w-28 shrink-0 justify-center border border-[var(--color-border)]";

/**
 * "Start sharing": every way of starting a share (settings, status bar, command palette, tray) asks here first.
 * Mounted once; it shows while the share store's `startDialog` is set.
 */
export function ShareStartDialog() {
  const request = useShareStore((s) => s.startDialog);
  return request ? <StartForm onStarted={request.onStarted} /> : null;
}

/** The choices are a draft: nothing is remembered until Start is pressed. */
function StartForm({ onStarted }: { onStarted?: () => void }) {
  const [saved] = useState(useShareStore.getState);
  const [folder, setFolder] = useState(saved.folder);
  const [user, setUser] = useState(saved.user);
  const [pass, setPass] = useState(saved.pass);
  const [https, setHttps] = useState(saved.https);
  const [error, setError] = useState("");
  const busy = useShareStore((s) => s.busy);
  const qrLogin = useShareStore((s) => s.qrLogin);
  const upload = useShareStore((s) => s.upload);
  const manage = useShareStore((s) => s.manage);
  const close = useShareStore((s) => s.closeStartDialog);
  const problem = loginProblem(user, pass);
  const ready = !!folder && !problem && !busy;

  const choose = async () => {
    const picked = await open({ directory: true, multiple: false, defaultPath: folder || undefined });
    if (typeof picked === "string") { setFolder(picked); setError(""); }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setError("");
    const s = useShareStore.getState();
    s.setFolder(folder);
    s.setLogin(user, pass);
    s.setHttps(https);
    try {
      await s.start(folder);
    } catch (err) {
      setError(shareErrorMessage(err));
      return;
    }
    close();
    toast.success(onStarted ? "WebDAV sharing is on. Scan the QR code." : "WebDAV sharing is on.");
    onStarted?.();
  };

  return (
    <Dialog title="Start sharing" icon={<Network size={16} />} size="md" onClose={close} dismissable={!busy} onSubmit={(e) => void submit(e)} zClassName="z-[60]">
      <DialogBody>
        <div className="flex flex-col gap-3.5">
          <div className="flex flex-col gap-1.5 text-[13px]">
            <span className="font-medium">Folder</span>
            <div className="flex items-center gap-2">
              <code title={folder} className={`flex h-9 min-w-0 flex-1 items-center rounded-md border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] px-2 text-[12.5px] ${folder ? "" : "text-[var(--color-text-muted)]"}`}>
                <span className="truncate">{folder || "No folder picked yet"}</span>
              </code>
              <Button type="button" size="sm" className={BESIDE} icon={<FolderOpen size={13} />} disabled={busy} onClick={() => void choose()}>Choose…</Button>
            </div>
          </div>

          <label className="flex flex-col gap-1.5 text-[13px]">
            <span className="font-medium">User name</span>
            <Input className={FIELD} value={user} autoFocus spellCheck={false} autoComplete="off" maxLength={32} placeholder={DEFAULT_SHARE_USER}
                   aria-invalid={!!problem} onChange={(e) => setUser(e.target.value)} />
          </label>

          <div className="flex flex-col gap-1.5 text-[13px]">
            <span className="font-medium">Password</span>
            <PasswordInput action={{ label: "Generate password", icon: <RefreshCw size={14} />, onClick: () => { if (!busy) setPass(generateSharePassword()); } }}
                           aria-label="Password" className={FIELD} value={pass} maxLength={64} placeholder="Empty: a random one is made" autoComplete="new-password"
                             aria-invalid={!!problem} onChange={(e) => setPass(e.target.value)} />
            {problem
              ? <p role="alert" className="text-xs text-[var(--color-danger)]">{problem}</p>
              : <p className="text-xs text-[var(--color-text-muted)]">At least 8 characters. Remembered until Notiq closes; never saved to disk.</p>}
          </div>

          <div className="flex flex-col gap-1.5 text-[13px]">
            <span className="font-medium">Connection type</span>
            <RadioCards label="Connection type" options={CONNECTIONS} value={https ? "https" : "http"} disabled={busy} onChange={(v) => setHttps(v === "https")} />
          </div>

          <p data-testid="share-start-access" className={`text-xs ${manage ? "text-[var(--color-danger)]" : "text-[var(--color-text-muted)]"}`}>
            {`A phone can: ${shareMode(upload, manage).toLowerCase()}.`}
            {manage ? " That includes deleting files, which can't be undone." : ""}
          </p>

          <p data-testid="share-start-qr-note" className="rounded-md border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] px-3 py-2 text-xs text-[var(--color-text-muted)]">
            {qrLogin
              ? "The QR code will contain the password: anyone who sees or photographs it can sign in. You can turn this off in Settings."
              : "The QR code will not contain the password: the phone asks for it."}
          </p>

          {error && <p role="alert" className="text-xs text-[var(--color-danger)]">{error}</p>}
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogButton cancel disabled={busy} onClick={close}>Cancel</DialogButton>
        <DialogButton variant="primary" type="submit" disabled={!ready} loading={busy} loadingText="Starting…">Start</DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
