import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import { PasswordInput } from "../ui/PasswordInput";
import { ARM_MS, CommandBlock, Facts, ReasonNote, type Row } from "./SshTerminalApproval";
import { onSudoChanged, sudoAnswer, sudoPending, type SudoAsk } from "../../lib/sudo";

/** The moment in this computer's own time zone, with the zone named. */
const askedAt = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" });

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
    const t = setInterval(() => { void refresh(); }, 1000);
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
  const [remember, setRemember] = useState(false);
  const [armed, setArmed] = useState(false);
  useEffect(() => { const t = setTimeout(() => setArmed(true), ARM_MS); return () => clearTimeout(t); }, []);
  const ready = armed && !!password && !busy;

  const answer = async (allow: boolean) => {
    setBusy(true);
    setError("");
    try {
      await sudoAnswer(ask.key, allow, allow ? password : null, allow && remember);
      setPassword("");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      await onDone();
    }
  };

  const rows: Row[] = [
    ["Entry", ask.title], ["Server", ask.target],
    ["Asked by", `${ask.user || "a user with no name"} (user id ${ask.uid}) on the server`],
    ["Runs as", ask.runAs], ["Folder", ask.folder], ["Asked at", askedAt(ask.askedAt)],
  ];
  const left = `${Math.floor(ask.secondsLeft / 60)}:${String(ask.secondsLeft % 60).padStart(2, "0")}`;

  return (
    <Dialog role="alertdialog" size="sm" icon="shield" zClassName="z-[96000]" title={`Run as ${ask.runAs} on the server?`}
            onClose={() => void answer(false)} closeOnBackdrop={false} defaultFocus="cancel">
      <DialogBody message="A program on this server asks to run this command.">
        <div className="flex flex-col gap-3">
          <CommandBlock command={ask.command} />
          {ask.reason ? <ReasonNote reason={ask.reason} /> : <p className="m-0 text-xs text-[var(--color-text-muted)]">No reason was given.</p>}
          <Facts rows={rows} />
          <p className="m-0 rounded-md border border-[var(--color-border)] px-2 py-1.5 text-xs text-[var(--color-text-muted)]">
            Notiq checks the files named in the command. Files it opens by itself, such as a Makefile in the folder, are not checked.
          </p>
          <label className="flex flex-col gap-1.5 border-t border-[var(--color-border)] pt-3 text-xs font-medium text-[var(--color-text)]">
            Master password
            <PasswordInput autoComplete="current-password" placeholder="Needed to run it" value={password} onChange={(e) => setPassword(e.target.value)}
                           onKeyDown={(e) => { if (e.key === "Enter" && ready) void answer(true); }} />
          </label>
          <label className="flex items-start gap-2 text-xs text-[var(--color-text)]">
            <input type="checkbox" className="mt-0.5" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            <span>Don't ask again for this same command: 5 more runs within 10 minutes</span>
          </label>
          {remember && (
            <p role="alert" className="m-0 text-xs text-[var(--color-danger,#dc2626)]">
              Those runs get {ask.runAs} without you seeing them. Files the command opens by itself can change in between.
            </p>
          )}
          {error && <p role="alert" className="m-0 text-xs text-[var(--color-danger,#dc2626)]">{error}</p>}
          <p className="m-0 text-xs tabular-nums text-[var(--color-text-muted)]">Expires in {left}</p>
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogButton cancel disabled={busy} onClick={() => void answer(false)}>Deny</DialogButton>
        <DialogButton variant="primary" disabled={!ready} onClick={() => void answer(true)}>Run as {ask.runAs}</DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
