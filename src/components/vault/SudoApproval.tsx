import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import { PasswordInput } from "../ui/PasswordInput";
import { ARM_MS, CommandBlock, Facts, type Row } from "./SshTerminalApproval";
import { onSudoChanged, sudoAnswer, sudoPending, type SudoAsk } from "../../lib/sudo";

/** Asks about a command a server wants to run as root. Mounted once in the main window's shell. */
export function SudoApproval() {
  const [asks, setAsks] = useState<SudoAsk[]>([]);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const got = await sudoPending();
      if (mine === seq.current) setAsks(got ?? []);
    } catch {
      // Not the desktop app.
    }
  }, []);
  useEffect(() => { const off = onSudoChanged(() => { void refresh(); }); void refresh(); return off; }, [refresh]);
  // A request runs out on its own; nothing else would say so.
  useEffect(() => {
    if (!asks.length) return;
    const t = setInterval(() => { void refresh(); }, 2000);
    return () => clearInterval(t);
  }, [asks.length, refresh]);

  const ask = asks[0];
  // Keyed: the next request starts with an empty password and Deny focused.
  return ask ? <SudoDialog key={ask.key} ask={ask} onDone={refresh} /> : null;
}

function SudoDialog({ ask, onDone }: { ask: SudoAsk; onDone: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [armed, setArmed] = useState(false);
  useEffect(() => { const t = setTimeout(() => setArmed(true), ARM_MS); return () => clearTimeout(t); }, []);
  const ready = armed && !!password && !busy;

  const answer = async (allow: boolean) => {
    setBusy(true);
    setError("");
    try {
      await sudoAnswer(ask.key, allow, allow ? password : null);
      setPassword("");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      await onDone();
    }
  };

  const rows: Row[] = [["Entry", ask.title], ["Server", ask.target], ["Runs as", ask.runAs], ["Folder", ask.folder], ["Asked by user id", String(ask.uid)]];

  return (
    <Dialog role="alertdialog" size="sm" icon="shield" zClassName="z-[96000]" title={`Run as ${ask.runAs} on the server?`}
            onClose={() => void answer(false)} closeOnBackdrop={false} defaultFocus="cancel">
      <DialogBody message="A program on this server asks to run this command."
                  detail="Notiq checks the files named in the command. Files it opens by itself, such as a Makefile in the folder, are not checked.">
        <CommandBlock command={ask.command} />
        <Facts rows={rows} />
        <label className="block text-xs text-[var(--color-text-muted)]">
          Master password
          <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)}
                         onKeyDown={(e) => { if (e.key === "Enter" && ready) void answer(true); }} />
        </label>
        {error && <p role="alert" className="m-0 text-xs text-[var(--color-danger,#dc2626)]">{error}</p>}
      </DialogBody>
      <DialogFooter>
        <DialogButton cancel disabled={busy} onClick={() => void answer(false)}>Deny</DialogButton>
        <DialogButton variant="primary" disabled={!ready} onClick={() => void answer(true)}>Run as {ask.runAs}</DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
