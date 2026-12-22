import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SquareTerminal } from "lucide-react";
import { Dialog, DialogBody, DialogButton, DialogCheckbox, DialogFooter } from "../ui/Dialog";
import { Button } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";
import { useVaultStore } from "../../store/vaultStore";
import { toast } from "../../lib/toast";
import { onSshTerminalChanged, sshTerminalAnswer, sshTerminalPending, type SshTerminalRequest } from "../../lib/sshTerminal";

/** Allow becomes clickable this long after the question appears. */
export const ARM_MS = 600;

type Answer = (allow: boolean, remember: boolean) => void;

/**
 * Asks about a program waiting to sign in to a server through Notiq. Mounted once in the main window's shell.
 * "Started by" is what Notiq could find out about the connection's origin: a hint, not a guarantee.
 */
export function SshTerminalApproval() {
  const [request, setRequest] = useState<SshTerminalRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const unlocked = useVaultStore((s) => s.unlocked);
  const seq = useRef(0);
  const answering = useRef(false);
  /** Requests already answered: a read that was on its way must not bring one back. */
  const answered = useRef(new Set<number>());

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const got = await sshTerminalPending();
      if (mine === seq.current) setRequest(got && !answered.current.has(got.id) ? got : null);
    } catch {
      // Not the desktop app, or the feature isn't there.
    }
  }, []);

  // Listening comes first, so a request that lands during the first read isn't missed. Also after an unlock or lock.
  useEffect(() => onSshTerminalChanged(() => { void refresh(); }), [refresh]);
  useEffect(() => { void refresh(); }, [refresh, unlocked]);

  if (!request) return null;

  const answer: Answer = (allow, remember) => {
    if (answering.current) return;
    answering.current = true;
    setBusy(true);
    const { id } = request;
    void (async () => {
      try {
        await sshTerminalAnswer(id, allow, remember);
        answered.current.add(id);
      } catch (e) {
        toast.error(`Couldn't answer the terminal: ${String(e)}`);
      } finally {
        answering.current = false;
        setBusy(false);
        setRequest((cur) => (cur?.id === id ? null : cur));
        void refresh();
      }
    })();
  };

  if (request.locked) return <LockedBanner busy={busy} onDeny={() => answer(false, false)} />;
  // Keyed: the next request starts with the box unticked and Deny focused.
  return <ApprovalDialog key={`${request.id}-${request.kind}`} request={request} busy={busy} onAnswer={answer} />;
}

/** Not a dialog: the unlock screen underneath stays usable. */
function LockedBanner({ busy, onDeny }: { busy: boolean; onDeny: () => void }) {
  return createPortal(
    <div role="status" data-testid="ssh-terminal-locked"
         className="fixed top-12 left-1/2 -translate-x-1/2 z-[96000] w-max max-w-[92vw] flex items-center gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] pl-3 pr-2 py-2 text-sm text-[var(--color-text)] shadow-lg">
      <SquareTerminal size={15} className="shrink-0 text-[var(--color-primary)]" aria-hidden />
      <span className="min-w-0">A terminal is waiting. Unlock Notiq to continue.</span>
      <Button size="sm" variant="primary" className="shrink-0" onClick={() => useVaultStore.getState().setDialog("unlock")}>Unlock</Button>
      <Button size="sm" className="shrink-0 border border-[var(--color-border)]" disabled={busy} onClick={onDeny}>Deny</Button>
    </div>,
    document.body,
  );
}

/** A row's third part, when there is one, is shown in a tooltip over the value. */
export type Row = [term: string, value: string, hint?: { path: string | null }];

export function Facts({ rows }: { rows: Row[] }) {
  return (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      {rows.map(([term, value, hint]) => (
        <div key={term} className="contents">
          <dt className="text-[var(--color-text-muted)]">{term}</dt>
          <dd className="m-0 min-w-0 break-all font-mono">
            {hint ? (
              <Tooltip content={hint.path ?? "Notiq could not find out which program this is."}
                       description="As far as Notiq could tell. It can't be checked, so allow only what you started yourself.">
                <span tabIndex={0} data-testid="ssh-terminal-program">{value}</span>
              </Tooltip>
            ) : value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** An agent's command, whole and as it is (the app refuses one with characters that can't be seen). */
export function CommandBlock({ command }: { command: string }) {
  return (
    <pre tabIndex={0} aria-label="Command" data-testid="ssh-run-command"
         className="m-0 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] px-2 py-1.5 font-mono text-xs">{command}</pre>
  );
}

/** Why the agent says it wants this. Its own words, and said to be: the command is what runs. */
export function ReasonNote({ reason }: { reason: string }) {
  return (
    <div data-testid="ssh-run-reason" className="rounded-md border border-[var(--color-border)] px-2 py-1.5 text-xs">
      <div className="text-[var(--color-text-muted)]">Why, in the AI's words (not checked by Notiq)</div>
      <div className="mt-0.5 max-h-32 overflow-auto whitespace-pre-wrap break-words text-[var(--color-text)]">{reason}</div>
    </div>
  );
}

/** Running a server's commands unasked is chosen here, with what that gives away said as soon as it is ticked. */
export function AutoApprove({ alias, checked, onChange }: { alias: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <DialogCheckbox checked={checked} onChange={onChange} label={`Auto-approve commands on "${alias}"`} />
      {checked && (
        <p role="alert" data-testid="ssh-auto-warning"
           className="m-0 rounded-md border border-[var(--color-warning,#d97706)] px-2 py-1.5 text-xs text-[var(--color-text)]">
          <strong>Warning:</strong> AI agents will run any command on this server without showing it to you, including ones
          that delete data or stop services. That can't be undone. It lasts until the vault locks or Notiq quits; you can
          stop it sooner in Settings, Vault.
        </p>
      )}
    </>
  );
}

export const RUN_AND_AUTO = "Run and auto-approve";

/** The words of each kind of question. */
export const QUESTIONS = {
  connect: { title: "Allow this connection?", about: "A program on this PC wants to connect to this server.", allow: "Allow", deny: "Deny" },
  trust: { title: "Trust this server?", about: "This is the first time you connect to this server through Notiq.", allow: "Trust and connect", deny: "Cancel" },
  run: { title: "Run this command?", about: "An AI agent wants to run this command on the server.", allow: "Run", deny: "Deny" },
} as const;

/** What the question shows, in the main window's dialog and in the prompt window alike. */
export function approvalRows(request: SshTerminalRequest): Row[] {
  const rows: Row[] = [
    ["Entry", request.title], ["Server", request.target], ["Terminal name", request.alias],
    ["Started by", request.program || "Unknown program", { path: request.programPath || null }],
  ];
  const key = request.hostKey;
  // The key can be a jump host's, not the server's: say whose it is.
  if (request.kind === "trust" && key) rows.push(["Key of", `${key.host}:${key.port}`], ["Key type", key.alg], ["Fingerprint", key.fp]);
  return rows;
}

function ApprovalDialog({ request, busy, onAnswer }: { request: SshTerminalRequest; busy: boolean; onAnswer: Answer }) {
  const [remember, setRemember] = useState(false);
  // A program picks the moment this appears: a click already on its way must not land on Allow.
  const [armed, setArmed] = useState(false);
  useEffect(() => { const t = setTimeout(() => setArmed(true), ARM_MS); return () => clearTimeout(t); }, []);
  const trust = request.kind === "trust";
  const words = QUESTIONS[request.kind];
  const key = request.hostKey;
  const deny = () => onAnswer(false, false);
  /** The second click of a double click must not land on the request that has just taken this one's place. */
  const once = (run: () => void) => (e: React.MouseEvent) => { if (e.detail <= 1) run(); };

  const rows = approvalRows(request);

  return (
    <Dialog role="alertdialog" size="sm" icon="shield" zClassName="z-[96000]"
            title={words.title}
            onClose={deny} closeOnBackdrop={false} defaultFocus="cancel">
      <DialogBody
        message={words.about}
        detail={trust ? "Check that the fingerprint below belongs to the machine named under “Key of” before you trust it." : undefined}>
        {request.kind === "run" && <CommandBlock command={request.command ?? ""} />}
        {request.kind === "run" && !!request.reason && <ReasonNote reason={request.reason} />}
        <Facts rows={rows} />
        {request.kind === "connect" && <DialogCheckbox checked={remember} onChange={setRemember} label="Don't ask again for 10 minutes, for any program on this PC" />}
        {request.kind === "run" && <AutoApprove alias={request.alias} checked={remember} onChange={setRemember} />}
      </DialogBody>
      <DialogFooter>
        <DialogButton cancel disabled={busy} onClick={once(deny)}>{words.deny}</DialogButton>
        <DialogButton variant="primary" disabled={busy || !armed || !request.target || (trust && !key)}
                      onClick={once(() => onAnswer(true, !trust && remember))}>
          {request.kind === "run" && remember ? RUN_AND_AUTO : words.allow}
        </DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
