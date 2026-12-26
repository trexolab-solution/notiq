import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ChevronRight, Clock } from "lucide-react";
import { Dialog, DialogBody, DialogButton } from "../ui/Dialog";
import { PasswordInput } from "../ui/PasswordInput";
import { CopyIconButton } from "./CopyIconButton";
import { SudoDisclosure } from "./SudoDisclosure";
import { ARM_MS, CommandBlock, OptionCheck, ReasonNote } from "./SshTerminalApproval";
import { onSudoChanged, sudoAnswer, sudoPending, type SudoAsk } from "../../lib/sudo";
import { helloStatus } from "../../lib/hello";

/** The moment in this computer's own time zone, with the zone named. */
const askedAt = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" });

/** A script's line breaks and tabs, shown as such. A typed backslash is doubled by the app, so it stays as written. */
const lined = (command: string) =>
  command.replace(/(?<!\\)((?:\\\\)*)\\([nt])/g, (_, typed: string, c: string) => typed + (c === "n" ? "\n" : "\t"));
/** The shown command as a shell takes it, for copying. */
const runnable = (command: string) =>
  command.replace(/\\(\\|n|t|r|u\{([0-9a-f]+)\})/g, (_, c: string, code?: string) =>
    code ? String.fromCodePoint(parseInt(code, 16)) : c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : "\\");

/**
 * Asks about a command a server wants to run as root. In its own small window (`SudoPromptApp`), and mounted in the
 * main window too, which only gets the requests when that window can't be made.
 */
export function SudoApproval({ onAsking, onListening }: { onAsking?: (asking: boolean) => void; onListening?: () => void } = {}) {
  const [asks, setAsks] = useState<SudoAsk[] | null>(null);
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
  const listening = useRef(onListening);
  useEffect(() => { const off = onSudoChanged(() => { void refresh(); }); void refresh(); listening.current?.(); return off; }, [refresh]);
  const waiting = asks ? asks.length : null;
  const tell = useRef(onAsking);
  useEffect(() => { tell.current = onAsking; });
  useEffect(() => { if (waiting !== null) tell.current?.(waiting > 0); }, [waiting]);
  // A request runs out on its own; nothing else would say so.
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => { void refresh(); }, 1000);
    return () => clearInterval(t);
  }, [waiting, refresh]);

  const ask = asks?.[0];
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
  const [seen, setSeen] = useState(false);
  const [scriptSeen, setScriptSeen] = useState(false);
  // A short command is open from the start; anything longer is opened by the person, and Run waits for that.
  const [open, setOpen] = useState(() => ask.content === null && !ask.script && !ask.command.includes("\\n") && ask.command.length <= 120);
  const [helloOn, setHelloOn] = useState(false);
  useEffect(() => { void Promise.resolve().then(helloStatus).then((s) => setHelloOn(s.enabled)).catch(() => {}); }, []);
  // A typed password wins; with none, the button asks Windows Hello.
  const hello = helloOn && !password;
  // Notiq's own update, matched to the letter by the app: there is nothing in it for the person to check.
  const ours = ask.update === true;
  // The answer stays in view while the rest scrolls, so the script's end must have been brought into view too.
  const [inView, setInView] = useState(false);
  const read = ours || (seen && inView && (ask.content === null || scriptSeen));
  const ready = armed && read && (!!password || hello) && !busy;
  const commands = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const mark = end.current;
    const body = mark?.closest("[data-dialog-body]");
    if (!mark || !body) return;
    const look = () => {
      const box = body.getBoundingClientRect();
      // Nothing has a size in a window not yet laid out: that is not the same as being in view.
      if (box.height > 0 && mark.getBoundingClientRect().bottom <= box.bottom + 2) setInView(true);
    };
    // What fitted before may not fit now.
    const again = () => { setInView(false); look(); };
    // Opening the command moves the end: looked at afresh.
    again();
    body.addEventListener("scroll", look);
    window.addEventListener("resize", again);
    // In a window still hidden nothing has a size yet: looked again once it is on screen.
    const later = setTimeout(look, ARM_MS);
    window.addEventListener("focus", look);
    // A line that appears above the end moves it after it was looked at.
    const content = body.firstElementChild;
    let tall = content?.scrollHeight;
    const grown = content && typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => { if (content.scrollHeight !== tall) { tall = content.scrollHeight; again(); } })
      : null;
    if (content) grown?.observe(content);
    return () => {
      grown?.disconnect();
      clearTimeout(later);
      body.removeEventListener("scroll", look);
      window.removeEventListener("resize", again);
      window.removeEventListener("focus", look);
    };
  }, [open]);

  const answer = async (allow: boolean) => {
    setBusy(true);
    setError("");
    try {
      await sudoAnswer(ask.key, allow, allow && !hello ? password : null, allow && remember, allow && hello);
      setPassword("");
    } catch (e) {
      setError(String(e));
      // A failure may have turned Hello off.
      if (hello) setHelloOn(await helloStatus().then((s) => s.enabled).catch(() => false));
    } finally {
      setBusy(false);
      await onDone();
    }
  };

  // Alt+F4 on the small window.
  const deny = useRef(() => {});
  useEffect(() => { deny.current = () => { void answer(false); }; });
  useEffect(() => {
    const off = Promise.resolve().then(() => listen("sudo:dismiss", () => deny.current())).catch(() => undefined);
    return () => { void off.then((un) => un?.()); };
  }, []);
  const command = ask.script ? lined(ask.command) : ask.command;
  const count = command.split("\n").length + (ask.content?.split("\n").length ?? 0);
  // The last half minute catches the eye, the last ten seconds more so.
  const urgency = ask.secondsLeft <= 10 ? "font-bold text-[var(--color-danger,#dc2626)] motion-safe:animate-pulse"
    : ask.secondsLeft <= 30 ? "font-semibold text-[var(--color-warning)]" : "text-[var(--color-text-muted)]";
  const left = `${Math.floor(ask.secondsLeft / 60)}:${String(ask.secondsLeft % 60).padStart(2, "0")}`;

  return (
    <Dialog role="alertdialog" size="md" icon="shield" zClassName="z-[96000]" title={<>Run as {ask.runAs}?<span className="block whitespace-normal break-all text-xs font-normal text-[var(--color-text-muted)]">{ask.title} · {ask.target}</span></>}
            onClose={() => void answer(false)} closeOnBackdrop={false} defaultFocus="cancel">
      <DialogBody>
        <div className="flex flex-col gap-3">
          {ask.approver && (
            <p role="alert" className="m-0 rounded-lg border border-[var(--color-warning)] px-3 py-2 text-xs text-[var(--color-text)]">
              <strong>{ask.approver.add ? "This lets another computer approve root commands" : "This removes a computer that can approve"}:</strong>{" "}
              {ask.approver.name} <span className="font-mono font-semibold">{ask.approver.code}</span>.{" "}
              {ask.approver.add
                ? "Approve only if you started it, and that code is on that computer's own screen. Anyone on the server can ask for this."
                : ask.approver.this ? "That is this computer." : "Check the code against the list in the entry."}
            </p>
          )}
          {ask.touches && (
            <p role="alert" className="m-0 rounded-lg border border-[var(--color-warning)] px-3 py-2 text-xs text-[var(--color-text)]">
              <strong>This may change who can approve root commands.</strong> Deny it unless you know exactly what it does.
            </p>
          )}
          {ask.update === false && (
            <p role="alert" className="m-0 rounded-lg border border-[var(--color-warning)] px-3 py-2 text-xs text-[var(--color-text)]">
              <strong>This is not Notiq's helper update,</strong> though it mentions the helper. Deny it unless you know what it is.
            </p>
          )}
          {ours ? (
            <>
              <p className="m-0 text-[13px] text-[var(--color-text)]">
                <strong>Notiq's own helper update.</strong> It downloads this version's helper, checks it and installs it.
              </p>
              <SudoDisclosure title="Show the command"><CommandBlock command={ask.command} /></SudoDisclosure>
            </>
          ) : (
            <>
              {ask.reason ? <ReasonNote reason={ask.reason} /> : <p className="m-0 text-xs text-[var(--color-text-muted)]">No reason was given.</p>}
              <div ref={commands} className="overflow-hidden rounded-lg border border-[var(--color-border)]">
                <div className="flex items-center gap-1 pr-1.5">
                  <button type="button" aria-expanded={open} onClick={() => setOpen((was) => !was)}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent px-3 py-2 text-left text-[13px] font-medium text-[var(--color-text)] hover:bg-[var(--color-bg-tertiary)]">
                    <ChevronRight size={14} aria-hidden className={`shrink-0 text-[var(--color-text-muted)] transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
                    {open ? "Command" : "View command"}
                    {count > 1 && <span className="text-xs font-normal text-[var(--color-text-muted)]">{count} lines</span>}
                  </button>
                  <CopyIconButton value={runnable(ask.command)} label="command" />
                </div>
                {/* Mounted only while open: a hidden box has no size, and would count as read. */}
                {open && (
                  <div className="border-t border-[var(--color-border)]">
                    <CommandBlock bare command={command} onSeen={setSeen} />
                    {ask.content !== null && (
                      <div className="border-t border-[var(--color-border)] p-3"><CommandBlock label="Script" command={ask.content} onSeen={setScriptSeen} /></div>
                    )}
                  </div>
                )}
              </div>
              <div ref={end} aria-hidden className="-mt-3 h-0" />
            </>
          )}
          <p className="m-0 text-xs leading-relaxed text-[var(--color-text-muted)]">
            Folder <span className="break-all font-mono text-[var(--color-text)]">{ask.folder}</span> · {ask.user || "a user with no name"} (user id {ask.uid}) · asked {askedAt(ask.askedAt)}
            {!ours && <span className="block">Files the command opens by itself, or from a script in it, are not checked.</span>}
          </p>
        </div>
      </DialogBody>
      {/* Outside the scrolling part: what is needed to answer is never out of sight. */}
      <div className="flex shrink-0 flex-col gap-2.5 border-t border-[var(--color-border)] px-[var(--dlg-pad-x)] py-3">
          <label className="flex flex-col gap-1.5 text-[13px] font-medium text-[var(--color-text)]">
            <span className="flex items-baseline justify-between">
              Master password
              <span data-testid="sudo-countdown" aria-label={`Expires in ${left}`} className={`inline-flex items-center gap-1 text-xs font-normal tabular-nums ${urgency}`}><Clock size={12} aria-hidden />{left}</span>
            </span>
            <PasswordInput autoFocus autoComplete="current-password" placeholder={helloOn ? "Or use Windows Hello below" : "Required to approve"} value={password} onChange={(e) => setPassword(e.target.value)}
                           onKeyDown={(e) => { if (e.key === "Enter" && password && ready) void answer(true); }} />
          </label>
          {ours || ask.approver || ask.touches ? null : ask.script ? (
            <p role="alert" className="m-0 text-xs leading-relaxed text-[var(--color-text-muted)]">
              <strong className="text-[var(--color-warning)]">This runs a script.</strong>{" "}
              {ask.content !== null && "Its owner can change the file, so the server runs the copy shown above, from a folder of its own. "}
              Files it reads or runs, for instance ones it copies or includes, are not shown or checked, and whoever owns them can
              change them.
            </p>
          ) : <OptionCheck checked={remember} onChange={setRemember} label="Don't ask again for this command"
                       hint="5 more times, for 10 minutes"
                       warning={`Those runs get ${ask.runAs} without you seeing them. Files the command opens by itself can change in between.`} />}
          {!read && (
            // Said beside the button: the note under a long command has scrolled out of sight by now.
            <button type="button" onClick={() => { setOpen(true); (seen && !inView ? end : commands).current?.scrollIntoView({ block: seen && !inView ? "end" : "start" }); }}
                    className="cursor-pointer border-0 bg-transparent p-0 text-left text-xs font-medium text-[var(--color-warning)] underline">
              {open ? `To enable Run: scroll the ${ask.content !== null && seen ? "script" : "command"} above to its end.` : "View the command to enable Run."}
            </button>
          )}
          {error && <p role="alert" className="m-0 text-xs text-[var(--color-danger,#dc2626)]">{error}</p>}
          <div className="grid grid-cols-2 gap-2">
            <DialogButton cancel className="justify-center" disabled={busy} onClick={() => void answer(false)}>Deny</DialogButton>
            <DialogButton variant="primary" className="justify-center" disabled={!ready} onClick={() => void answer(true)}>{hello ? "Run with Windows Hello" : `Run as ${ask.runAs}`}</DialogButton>
          </div>
      </div>
    </Dialog>
  );
}
