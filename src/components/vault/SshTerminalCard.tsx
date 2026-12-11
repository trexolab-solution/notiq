import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronRight, CircleCheck, CircleDashed, Code, Copy, Link, Power, RefreshCw, ShieldCheck, TriangleAlert, Unlink } from "lucide-react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Tooltip } from "../ui/Tooltip";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Section } from "./EntryParts";
import { TunnelButtons, TunnelLine, useSshTunnel } from "./SshTunnel";
import { useVaultStore } from "../../store/vaultStore";
import {
  aliasError, onSshTerminalChanged, sshTerminalConfigAdd, sshTerminalConfigRemove, sshTerminalDisable,
  sshTerminalEnable, sshTerminalFixAccess, sshTerminalStatus, type SshTerminalStatus,
} from "../../lib/sshTerminal";
import type { Tab } from "../../types";

const TITLE = "Use from your own terminal";
const GIT_COMMAND = "git config --global core.sshCommand C:/Windows/System32/OpenSSH/ssh.exe";
const iconButton = "!p-0 h-7 w-7 justify-center shrink-0";
const codeBox = "rounded-md border border-[var(--color-border)] bg-[var(--color-editor-bg)] text-xs font-mono";
const muted = "text-xs text-[var(--color-text-muted)]";

/** A plain copy: commands and the config block are not secrets, so the clipboard is not wiped afterwards. */
function PlainCopy({ value, label, tip, detail }: { value: string; label: string; tip: string; detail: string }) {
  const { copied, copy } = useCopyToClipboard();
  return (
    <Tooltip content={copied ? "Copied" : tip} description={copied ? undefined : detail}>
      <Button size="sm" aria-label={copied ? `${label} copied` : `Copy ${label}`}
              icon={copied ? <Check size={13} style={{ color: "var(--color-success)" }} /> : <Copy size={13} />}
              disabled={!value} className={iconButton} onClick={() => { void copy(value); }} />
    </Tooltip>
  );
}

/** The change in progress, so only the control that started it shows it. */
type Pending = "power" | "link" | "unlink" | "name" | "access" | null;

function CommandLine({ command, label, detail }: { command: string; label: string; detail: string }) {
  return (
    <div className={`flex items-center gap-2 min-w-0 pl-3 pr-1 py-1 ${codeBox}`}>
      <span aria-hidden className="select-none text-[var(--color-primary)]">&gt;</span>
      <code className="flex-1 min-w-0 break-all leading-5 py-1">{command}</code>
      <PlainCopy value={command} label={label} tip="Copy command" detail={detail} />
    </div>
  );
}

/** One setting of the panel: its name beside the value, or above it where there is no room. */
function Line({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  const Tag = htmlFor ? "label" : "span";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
      <Tag htmlFor={htmlFor} className={`flex-[0_0_5.5rem] ${muted}`}>{label}</Tag>
      <div className="flex-[1_1_15rem] min-w-0">{children}</div>
    </div>
  );
}

/**
 * Whether ssh knows this server, in words, with the one thing to do about it. The button stays in the same place
 * both ways, so linking and unlinking never move anything under the pointer.
 */
function LinkState({ state, blocked, alias, pending, disabled, onLink, onUnlink, tools }: {
  state: SshTerminalStatus["configState"]; blocked: boolean; alias: string; pending: Pending; disabled: boolean;
  onLink: () => void; onUnlink: () => void; tools: React.ReactNode;
}) {
  const look = blocked ? { Icon: TriangleAlert, tone: "text-[var(--color-warning)]", title: "SSH is blocked" } : {
    added: { Icon: CircleCheck, tone: "text-[var(--color-success)]", title: "Linked to your SSH config" },
    absent: { Icon: CircleDashed, tone: "text-[var(--color-text-muted)]", title: "Not linked" },
    outdated: { Icon: TriangleAlert, tone: "text-[var(--color-warning)]", title: "Link needs an update" },
  }[state];
  const name = <code className="font-mono text-[var(--color-text)]">ssh {alias}</code>;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
      <look.Icon size={15} aria-hidden className={`shrink-0 ${look.tone}`} />
      <div role="status" className="flex-[1_1_9rem] min-w-0">
        <p className="text-xs font-semibold">{look.title}</p>
        <p className={muted}>
          {blocked ? <>{name} fails until the file permissions are fixed.</>
            : state === "added" ? <>{name} works in any terminal.</>
            : state === "absent" ? <>Link it to use {name}.</>
            : <>This entry changed after it was linked.</>}
        </p>
      </div>
      <div className="ml-auto flex items-center gap-1">
        {tools}
        {state === "outdated" && (
          <Tooltip content="Update link" description="Writes this entry's new details to your SSH config.">
            <Button size="sm" variant="primary" aria-label="Update SSH config link" icon={<RefreshCw size={13} />}
                    className={iconButton} loading={pending === "link"} loadingText="" disabled={disabled} onClick={onLink} />
          </Tooltip>
        )}
        {state !== "absent" && (
          <Tooltip content="Unlink from SSH config" description={`Removes these lines, so ssh ${alias} stops working. Access stays on.`}>
            <Button size="sm" aria-label="Unlink from SSH config" icon={<Unlink size={13} />}
                    className={`${iconButton} border border-[var(--color-border)]`}
                    loading={pending === "unlink"} loadingText="" disabled={disabled} onClick={onUnlink} />
          </Tooltip>
        )}
        {state === "absent" && (
          <Tooltip content="Link to SSH config" description={`Adds this server to your SSH config, so ssh ${alias} works.`}>
            <Button size="sm" variant="primary" aria-label="Link to SSH config" icon={<Link size={13} />}
                    className={iconButton} loading={pending === "link"} loadingText="" disabled={disabled} onClick={onLink} />
          </Tooltip>
        )}
      </div>
    </div>
  );
}

/** On or off for this entry, at the top of the card. */
function PowerButton({ on, disabled, busy, onClick }: { on: boolean; disabled?: boolean; busy: boolean; onClick: () => void }) {
  const label = on ? "Turn off terminal access" : "Turn on terminal access";
  const detail = on ? "Also unlinks this server from your SSH config." : "Also links this server to your SSH config.";
  return (
    <Tooltip content={label} description={detail}>
      <Button size="sm" aria-label={label} aria-pressed={on} disabled={disabled} loading={busy} loadingText=""
              icon={<Power size={15} />} onClick={onClick}
              className={`!p-0 h-8 w-8 justify-center shrink-0 border ${on
                ? "border-[var(--color-success)]/40 bg-[var(--color-success)]/10 !text-[var(--color-success)] hover:!bg-[var(--color-success)]/20"
                : "border-[var(--color-border)]"}`} />
    </Tooltip>
  );
}

function Disclosure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <details className="group text-xs">
      <summary className="flex items-center gap-1 w-fit cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden rounded text-[var(--color-text-muted)] hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/50">
        <ChevronRight size={13} aria-hidden className="shrink-0 transition-transform group-open:rotate-90" />
        {label}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-xs text-[var(--color-warning)]">
      <TriangleAlert size={13} className="shrink-0 mt-px" aria-hidden />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** A saved SSH entry used from the user's own PowerShell, scp, git or VS Code. Shows nothing where unavailable. */
export function SshTerminalCard({ tab }: { tab: Tab }) {
  const path = tab.filePath;
  const unlocked = useVaultStore((s) => s.unlocked);
  const [status, setStatus] = useState<SshTerminalStatus | null>(null);
  /** The name being typed; null while it shows the saved one. */
  const [draft, setDraft] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(null);
  const [showLines, setShowLines] = useState(false);
  /** Goes up with every read and write, so an older read's answer never replaces a newer one. */
  const seq = useRef(0);
  const working = useRef(false);

  const refresh = useCallback(async () => {
    if (!path) return;
    const mine = ++seq.current;
    try {
      const got = await sshTerminalStatus(path);
      if (mine === seq.current) setStatus(got);
    } catch {
      // Locked, or not the desktop app: what is on screen stays.
    }
  }, [path]);

  // Also after a save and an unlock: both can change what is wrong or what the config block says.
  useEffect(() => { void refresh(); }, [refresh, tab.isDirty, unlocked]);
  useEffect(() => onSshTerminalChanged(() => { void refresh(); }), [refresh]);
  const tunnel = useSshTunnel(path, unlocked);

  if (!path || !status?.available) return null;

  const locked = !!tab.vaultLocked || !unlocked;
  const blocked = !!tab.isDirty || locked;
  const why = tab.isDirty ? "Save this entry (Ctrl+S) first. Your terminal uses the saved version."
    : locked ? "Unlock the vault first." : null;
  const { alias, configState, access } = status;
  const name = draft ?? alias;
  const nameChanged = name !== alias;
  const nameProblem = nameChanged ? aliasError(name) : null;

  const busy = pending !== null;
  const run = async (what: Exclude<Pending, null>, call: () => Promise<SshTerminalStatus>, after?: () => void) => {
    if (working.current) return;
    working.current = true;
    setPending(what);
    setError(null);
    try {
      const next = await call();
      seq.current += 1;
      setStatus(next);
      after?.();
    } catch (e) {
      setError(String(e));
      // A failed change can still have changed something: access goes off even when the SSH config can't be edited.
      void refresh();
    } finally {
      working.current = false;
      setPending(null);
    }
  };

  const saveName = () => {
    if (!nameChanged || nameProblem || blocked) return;
    void run("name", () => sshTerminalEnable(path, name), () => setDraft(null));
  };

  /** One press: access on, then the SSH config lines. If only the second fails, access stays on and says why. */
  const turnOn = () => run("power", async () => {
    await sshTerminalEnable(path, alias);
    return sshTerminalConfigAdd(path);
  });

  const errorLine = error && <p role="alert" className="text-xs text-[var(--color-danger)]">{error}</p>;
  const whyLine = why && <p className="text-xs text-[var(--color-text-muted)]" data-ssh-terminal-why="">{why}</p>;
  // The tunnel doesn't need terminal access: its buttons sit beside the power button either way.
  const tunnelButtons = <TunnelButtons path={path} tunnel={tunnel} blocked={blocked} why={why} />;
  const tunnelLine = <TunnelLine path={path} tunnel={tunnel} />;

  if (!status.enabled) {
    return (
      <div data-ssh-terminal="off">
        <Section title={TITLE}
                 hint={`Connect to this server from PowerShell, scp, git or VS Code Remote-SSH. Notiq signs in with the saved key or password after you allow it. Turning this on also adds “ssh ${alias}” to your SSH config.`}
                 aside={<>{tunnelButtons}<PowerButton on={false} busy={pending === "power"} disabled={busy || blocked || !!status.problem}
                                                      onClick={() => { void turnOn(); }} /></>}>
          {status.problem && <Warning>{status.problem}</Warning>}
          {whyLine}
          {errorLine}
          {tunnelLine}
        </Section>
      </div>
    );
  }

  return (
    <div data-ssh-terminal="on">
      <Section title={TITLE} hint="PowerShell, scp, git and VS Code sign in through Notiq. Your key and password stay in the vault."
               aside={<>{tunnelButtons}<PowerButton on busy={pending === "power"} disabled={busy}
                                                   onClick={() => { void run("power", () => sshTerminalDisable(path), () => setDraft(null)); }} /></>}>
        {status.problem && <Warning>{status.problem}</Warning>}
        {access && (
          <div className="flex flex-col items-start gap-2" data-ssh-access="">
            <Warning>
              SSH refuses to run because <code className="font-mono break-all">{access.account}</code> can change{" "}
              <code className="font-mono break-all">{access.file}</code>.{" "}
              {access.fixable
                ? "Fix permissions removes that access from your SSH config files. Your own access stays."
                : "Remove that access yourself: Notiq does not change this file."}
            </Warning>
            {access.fixable && (
              <Button size="sm" variant="primary" loading={pending === "access"} loadingText="Fixing…" disabled={busy}
                      onClick={() => { void run("access", () => sshTerminalFixAccess(path)); }}>
                Fix permissions
              </Button>
            )}
          </div>
        )}
        {whyLine}
        {errorLine}
        {tunnelLine}

        <div className="rounded-lg border border-[var(--color-border)] divide-y divide-[var(--color-border)] overflow-hidden">
          <Line label="Name" htmlFor="ssh-terminal-name">
            <div className="flex items-center gap-2">
              <Input id="ssh-terminal-name" value={name} spellCheck={false} autoComplete="off" className="font-mono"
                     aria-invalid={!!nameProblem} aria-describedby={nameProblem ? "ssh-terminal-name-error" : undefined}
                     onChange={(e) => { setDraft(e.target.value); setError(null); }}
                     onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); saveName(); } }} />
              {nameChanged && (
                <Button size="sm" variant="primary" className="shrink-0" disabled={!!nameProblem || blocked || busy} onClick={saveName}>
                  Save name
                </Button>
              )}
            </div>
            {nameProblem && <p id="ssh-terminal-name-error" className="mt-1 text-xs text-[var(--color-danger)]">{nameProblem}</p>}
          </Line>

          <Line label="SSH config">
            <LinkState state={configState} blocked={!!access} alias={alias} pending={pending} disabled={blocked || busy}
                       onLink={() => { void run("link", () => sshTerminalConfigAdd(path)); }}
                       onUnlink={() => { void run("unlink", () => sshTerminalConfigRemove(path)); }}
                       tools={<>
                         <Tooltip content={showLines ? "Hide config lines" : "View config lines"} description="What Notiq writes to your SSH config.">
                           <Button size="sm" aria-label="View config lines" aria-expanded={showLines} icon={<Code size={13} />}
                                   className={iconButton} onClick={() => setShowLines((v) => !v)} />
                         </Tooltip>
                         <PlainCopy value={status.configBlock} label="SSH config block" tip="Copy config lines" detail="To paste into an SSH config yourself." />
                       </>} />
            <div hidden={!showLines} className="mt-2">
              <p className={`mb-1 break-all !text-[11px] ${muted}`}>{status.configPath}</p>
              <pre data-ssh-config-block="" className={`m-0 px-3 py-2 whitespace-pre-wrap break-all leading-5 ${codeBox}`}>{status.configBlock}</pre>
            </div>
          </Line>

          <Line label="PowerShell">
            {/* Dimmed while ssh doesn't know the name; the row above says what to do. */}
            <div className={configState === "absent" ? "opacity-55" : ""}>
              <CommandLine command={`ssh ${alias}`} label="PowerShell command" detail="Run it in PowerShell to connect." />
            </div>
          </Line>

          <Line label="VS Code">
            <p className={muted}>
              F1, then Remote-SSH: Connect to Host, then <code className="font-mono text-[var(--color-text)]">{alias}</code>
            </p>
          </Line>
        </div>

        <div className="flex flex-col gap-2">
          <p className={`flex items-start gap-1.5 ${muted}`}>
            <ShieldCheck size={13} aria-hidden className="shrink-0 mt-px text-[var(--color-success)]" />
            <span className="min-w-0">
              Notiq asks you to allow each new connection. Keep Notiq running. Open connections stay open when the vault locks.
              {status.lastConnected != null &&
                ` Last connected ${new Date(status.lastConnected).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`}
            </span>
          </p>
          <Disclosure label="Not working? Common fixes">
            <ul className="m-0 pl-5 list-disc flex flex-col gap-2 text-[var(--color-text-muted)]">
              <li>Notiq is not running. Open it and try again.</li>
              <li>
                Git uses its own ssh. Point it at the Windows one:
                <div className="mt-1.5 text-[var(--color-text)]"><CommandLine command={GIT_COMMAND} label="git command" detail="Makes Git use the Windows ssh." /></div>
              </li>
              <li>The server is not trusted yet, or its key changed.</li>
              <li>A key with a passphrase needs the passphrase saved in this entry.</li>
              <li>One-time codes are not supported.</li>
              <li>Remote port forwarding (-R) is not supported.</li>
            </ul>
          </Disclosure>
        </div>
      </Section>
    </div>
  );
}
