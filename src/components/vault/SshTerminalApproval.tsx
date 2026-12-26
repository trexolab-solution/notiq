import { useCallback, useEffect, useLayoutEffect, useRef, useState, Fragment } from "react";
import { createPortal } from "react-dom";
import { Check, SquareTerminal, TriangleAlert } from "lucide-react";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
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

/** Values that are compared character by character are set in the code font; names and sentences are not. */
const EXACT = new Set(["Server", "Folder", "Terminal name", "Key of", "Key type", "Fingerprint"]);

export function Facts({ rows }: { rows: Row[] }) {
  return (
    <dl className="m-0 overflow-hidden rounded-lg border border-[var(--color-border)] text-xs">
      {rows.map(([term, value, hint]) => (
        <div key={term} className="grid grid-cols-[7rem_1fr] items-baseline gap-3 px-3 py-1.5 not-first:border-t not-first:border-[var(--color-border)]">
          <dt className="text-[var(--color-text-muted)]">{term}</dt>
          <dd className={`m-0 min-w-0 break-words text-[var(--color-text)] ${EXACT.has(term) ? "break-all font-mono" : ""}`}>
            {hint ? (
              <Tooltip content={hint.path ?? "Notiq could not find out which program this is."}
                       description="As far as Notiq could tell. It can't be checked, so allow only what you started yourself.">
                <span tabIndex={0} data-testid="ssh-terminal-program" className="cursor-help underline decoration-dotted underline-offset-2">{value}</span>
              </Tooltip>
            ) : value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * An agent's command, whole and as it is (the app refuses one with characters that can't be seen). A long one can
 * end far below the box, so `onSeen` stays false until its end has been on screen.
 */
export function CommandBlock({ command, onSeen, label = "Command", bare }: { command: string; onSeen?: (seen: boolean) => void; label?: string; bare?: boolean }) {
  const box = useRef<HTMLPreElement>(null);
  const [more, setMore] = useState(false);
  // Padding is named, not shown, so it can't push the rest out of sight.
  const text = command
    .replace(/\n(?:[ \t]*\n){2,}/g, (run) => `\n[${run.split("\n").length - 2} blank lines]\n`)
    .replace(/ {40,}/g, (run) => ` [${run.length} spaces] `);
  const lines = text.split("\n").length;
  const atEnd = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
  // How far it has been read through without a gap: a jump to the end skips the middle.
  const reached = useRef(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setMore(el.scrollHeight - el.clientHeight > 2);
    reached.current = el.scrollTop + el.clientHeight;
    onSeen?.(atEnd(el));
    // A smaller window can hide an end that was in view.
    // The text wraps anew, so what was read no longer says where: from the top again. Only when this box itself
    // changed: a window that merely grew or shrank around it must not take back what was read.
    let size = `${el.clientWidth}x${el.clientHeight}`;
    const resized = () => {
      const now = `${el.clientWidth}x${el.clientHeight}`;
      if (now === size) return;
      size = now;
      el.scrollTop = 0;
      reached.current = el.clientHeight;
      setMore(el.scrollHeight - el.clientHeight > 2);
      onSeen?.(atEnd(el));
    };
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, [command, onSeen]);
  return (
    <div>
      {!bare && <div className="mb-1 text-xs font-medium text-[var(--color-text-muted)]">{lines > 1 ? `${label} (${lines} lines)` : label}</div>}
      <pre ref={box} tabIndex={0} aria-label={label} data-testid="ssh-run-command"
           onScroll={(e) => {
             const el = e.currentTarget;
             if (el.scrollTop > reached.current + 2) return;
             reached.current = Math.max(reached.current, el.scrollTop + el.clientHeight);
             if (el.scrollHeight - reached.current <= 2) onSeen?.(true);
           }}
           className={`m-0 max-h-48 overflow-auto whitespace-pre-wrap break-all bg-[var(--color-bg)] px-3 py-3 font-mono text-sm leading-relaxed text-[var(--color-text)] select-text [direction:ltr] [unicode-bidi:bidi-override] ${bare ? "" : "rounded-lg border border-[var(--color-border)] font-semibold"}`}>{text}</pre>
      {more && (
        <p data-testid="ssh-run-more" className="m-0 mt-1 text-xs font-medium text-[var(--color-warning)]">
          There is more below. Scroll through to the end of the {label.toLowerCase()} to run it.
        </p>
      )}
      {/[^\t\n -~]/.test(command) && (
        <p className="m-0 mt-1 text-xs text-[var(--color-warning)]">Has characters outside plain English: check for look-alikes.</p>
      )}
    </div>
  );
}

/**
 * The four lines agents are asked to write, "What:" first. Null for anything else, which is then shown as it came:
 * nothing of the agent's text may be dropped or moved.
 */
function reasonParts(reason: string): [string, string][] | null {
  const parts: [string, string][] = [];
  const names = ["What", "Why", "Changes", "Undo"];
  for (const line of reason.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const found = /^(What|Why|Changes|Undo):\s*(.*)$/.exec(line);
    if (!found) {
      if (!parts.length) return null;
      parts[parts.length - 1][1] += ` ${line}`;
    } else if (names.indexOf(found[1]) <= names.indexOf(parts[parts.length - 1]?.[0] ?? "")) return null;
    else parts.push([found[1], found[2]]);
  }
  return parts[0]?.[0] === "What" && parts.every((p) => p[1]) ? parts : null;
}

/** Why the agent says it wants this, set apart to be read. Its own words, and said to be: the command is what runs. */
export function ReasonNote({ reason }: { reason: string }) {
  const parts = reasonParts(reason);
  if (parts) {
    const [what, ...rest] = parts;
    return (
      <div data-testid="ssh-run-reason"
           className="rounded-lg border border-[color-mix(in_srgb,var(--color-primary)_45%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] px-3 py-2.5">
        <div className="mb-1.5 text-xs font-medium text-[var(--color-primary)]">The AI says (not checked by Notiq)</div>
        <div className="max-h-48 overflow-auto break-words">
        <p className="m-0 text-[15px] font-semibold leading-snug text-[var(--color-text)]">{what[1]}</p>
        {rest.length > 0 && (
          <dl className="m-0 mt-2.5 grid grid-cols-[72px_minmax(0,1fr)] text-[13px] leading-snug">
            {rest.map(([name, value]) => (
              <Fragment key={name}>
                <dt className="border-t border-[var(--color-border)] py-1.5 text-xs text-[var(--color-text-muted)]">{name}</dt>
                <dd className="m-0 border-t border-[var(--color-border)] py-1.5 text-[var(--color-text)]">{value}</dd>
              </Fragment>
            ))}
          </dl>
        )}
        </div>
      </div>
    );
  }
  return (
    <div data-testid="ssh-run-reason"
         className="rounded-lg border border-[color-mix(in_srgb,var(--color-primary)_45%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] px-3 py-2.5">
      <div className="text-xs font-medium text-[var(--color-primary)]">Why, in the AI's words (not checked by Notiq)</div>
      <div className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--color-text)]">{reason}</div>
    </div>
  );
}

/** One choice with what it means under it, and what it gives away once ticked. The whole box is clickable. */
export function OptionCheck({ checked, onChange, label, hint, warning, warningTestId }: {
  checked: boolean; onChange: (on: boolean) => void; label: string; hint?: string; warning?: string; warningTestId?: string;
}) {
  const risky = checked && !!warning;
  return (
    <div className={`rounded-lg border transition-colors ${risky
      ? "border-[var(--color-warning)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)]"
      : "border-[var(--color-border)] hover:bg-[var(--color-bg-tertiary)]"}`}>
      <label className="flex cursor-pointer items-start gap-2.5 px-3 py-2.5">
        {/* Drawn from the theme: the native empty box is white on a dark dialog. */}
        <span className="relative mt-px flex size-4 shrink-0">
          <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)}
                 className="peer m-0 size-4 cursor-pointer appearance-none rounded border border-[var(--color-text-muted)] bg-transparent transition-colors checked:border-[var(--color-primary)] checked:bg-[var(--color-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-primary)]" />
          <Check size={12} strokeWidth={3} aria-hidden
                 className="pointer-events-none absolute top-0.5 left-0.5 text-[var(--color-bg)] opacity-0 peer-checked:opacity-100" />
        </span>
        <span className="min-w-0 text-[13px] leading-snug text-[var(--color-text)]">
          {label}
          {hint && <span className="mt-0.5 block text-xs text-[var(--color-text-muted)]">{hint}</span>}
        </span>
      </label>
      {risky && (
        <p role="alert" data-testid={warningTestId} className="m-0 flex items-start gap-2.5 px-3 pb-2.5 text-xs leading-relaxed text-[var(--color-text)]">
          <TriangleAlert size={16} aria-hidden className="mt-px shrink-0 text-[var(--color-warning)]" />
          <span>{warning}</span>
        </p>
      )}
    </div>
  );
}

/** Running a server's commands unasked is chosen here, with what that gives away said as soon as it is ticked. */
export function AutoApprove({ alias, checked, onChange }: { alias: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <OptionCheck checked={checked} onChange={onChange} label={`Auto-approve commands on "${alias}"`}
                 hint="Until the vault locks or Notiq quits"
                 warningTestId="ssh-auto-warning"
                 warning="AI agents will run any command on this server without showing it to you, including ones that delete data or stop services. That can't be undone. You can stop it sooner in Settings, Vault." />
  );
}

/** The one choice of a connection request. */
export function RememberConnection({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <OptionCheck checked={checked} onChange={onChange} label="Don't ask again for 10 minutes"
                 hint="Applies to any program on this PC that connects to this server" />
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
  const [seen, setSeen] = useState(request.kind !== "run");
  const trust = request.kind === "trust";
  const words = QUESTIONS[request.kind];
  const key = request.hostKey;
  const deny = () => onAnswer(false, false);
  /** The second click of a double click must not land on the request that has just taken this one's place. */
  const once = (run: () => void) => (e: React.MouseEvent) => { if (e.detail <= 1) run(); };

  const rows = approvalRows(request);

  return (
    <Dialog role="alertdialog" size="md" icon="shield" zClassName="z-[96000]"
            title={words.title}
            onClose={deny} closeOnBackdrop={false} defaultFocus="cancel">
      <DialogBody
        message={words.about}
        detail={trust ? "Check that the fingerprint below belongs to the machine named under “Key of” before you trust it." : undefined}>
        <div className="flex flex-col gap-3">
          {request.kind === "run" && <CommandBlock command={request.command ?? ""} onSeen={setSeen} />}
          {request.kind === "run" && !!request.reason && <ReasonNote reason={request.reason} />}
          <Facts rows={rows} />
          {request.kind === "connect" && <RememberConnection checked={remember} onChange={setRemember} />}
          {request.kind === "run" && <AutoApprove alias={request.alias} checked={remember} onChange={setRemember} />}
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogButton cancel disabled={busy} onClick={once(deny)}>{words.deny}</DialogButton>
        <DialogButton variant="primary" disabled={busy || !armed || !seen || !request.target || (trust && !key)}
                      onClick={once(() => onAnswer(true, !trust && remember))}>
          {request.kind === "run" && remember ? RUN_AND_AUTO : words.allow}
        </DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
