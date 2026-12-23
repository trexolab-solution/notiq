import { useEffect, useState } from "react";
import { PasswordInput } from "../ui/PasswordInput";
import { DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import { sudoInstall, sudoRemove } from "../../lib/sudo";
import { helloStatus } from "../../lib/hello";

/** Puts the helper on the server from here, over the entry's own login, or takes it off again. Only where this build
 *  knows the helper's checksum. */
export function SudoInstall({ path, login, passwordSaved, remove = false, onSavePassword, onInstalled, onBusy, onCancel, children }: {
  path: string; login: string; passwordSaved: boolean; remove?: boolean; onSavePassword: (password: string) => void; onInstalled: () => void; onBusy?: (busy: boolean) => void;
  onCancel?: () => void; children?: React.ReactNode;
}) {
  const [password, setPassword] = useState("");
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [failed, setFailed] = useState("");
  const [master, setMaster] = useState("");
  const [helloOn, setHelloOn] = useState(false);
  const [typing, setTyping] = useState(false);
  useEffect(() => { void Promise.resolve().then(helloStatus).then((s) => setHelloOn(s.enabled)).catch(() => {}); }, []);
  const hello = helloOn && !typing;
  const root = login === "root";
  const ready = (root || passwordSaved || !!password) && (!!master || hello) && !busy;

  const install = async () => {
    setBusy(true);
    onBusy?.(true);
    setFailed("");
    setResult("");
    try {
      setResult(await (remove ? sudoRemove : sudoInstall)(path, password, master, hello));
      // The field is only there where the entry has none, so nothing saved is replaced.
      if (keep && password) onSavePassword(password);
      setPassword("");
      setMaster("");
      onInstalled();
    } catch (e) {
      setFailed(String(e));
      // A failure may have turned Hello off.
      if (hello) setHelloOn(await helloStatus().then((s) => s.enabled).catch(() => false));
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  };

  const asks = !root && !passwordSaved;
  return (
    <>
    <DialogBody>
    <div className="flex flex-col gap-3 text-xs">
      {remove ? (
        <p className="m-0 text-[var(--color-text-muted)]">
          Takes the helper and its list of computers off this server. No computer can approve its root commands after this, and this entry's history is cleared.
        </p>
      ) : (
      <p className="m-0 text-[var(--color-text-muted)]">
        Installs on <span className="font-mono">{login}</span>{passwordSaved && !root ? " with the password saved in this entry" : ""}.
        Has an AI agent already run as {login}? Then cancel and use “By hand…” on the card: it could be waiting for the password.
      </p>
      )}
      {asks && (
        <>
          <label className="flex flex-col gap-1">
            sudo password for {login}
            <PasswordInput autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            Save this password in the entry
          </label>
        </>
      )}
      {!hello && (
        <label className="flex flex-col gap-1">
          Notiq master password
          <PasswordInput autoComplete="current-password" value={master} onChange={(e) => setMaster(e.target.value)} />
        </label>
      )}
      {failed && <pre role="alert" className="m-0 max-h-40 overflow-auto whitespace-pre-wrap text-[var(--color-danger,#dc2626)]">{failed}</pre>}
      {result && <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap text-[var(--color-text-muted)]">{result}</pre>}
      {children}
    </div>
    </DialogBody>
    <DialogFooter divided start={helloOn && (
      <button type="button" onClick={() => { setTyping(!typing); setMaster(""); }}
              className="cursor-pointer border-0 bg-transparent p-0 text-xs text-[var(--color-accent)] underline">
        {typing ? "Use Windows Hello" : "Use master password"}
      </button>
    )}>
      <DialogButton cancel disabled={busy} onClick={onCancel}>{result ? "Close" : "Cancel"}</DialogButton>
      <DialogButton variant={remove ? "danger" : "primary"} disabled={!ready} loading={busy}
                    loadingText={remove ? "Removing…" : "Installing…"} onClick={() => void install()}>
        {remove
          ? hello ? "Remove with Windows Hello" : "Remove from server"
          : hello ? "Install with Windows Hello" : "Install on server"}
      </DialogButton>
    </DialogFooter>
    </>
  );
}
