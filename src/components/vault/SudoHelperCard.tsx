import { useCallback, useEffect, useState } from "react";
import { Section } from "./EntryParts";
import { CopyIconButton } from "./CopyIconButton";
import { Toggle } from "../ui/Toggle";
import { StatusIcon } from "../ui/StatusIcon";
import { History, Monitor, ShieldCheck, KeyRound, MoreHorizontal, RefreshCw, Terminal, Trash2 } from "lucide-react";
import { Tooltip } from "../ui/Tooltip";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import { SudoInstall } from "./SudoInstall";
import { SudoDevices } from "./SudoDevices";
import { SudoHistory } from "./SudoHistory";
import { onSudoChanged, sudoHistory, sudoSetup, sudoStopAuto, sudoUpdate, sudoWatch, type SudoRecord, type SudoSetup } from "../../lib/sudo";

type Popup = "enable" | "setup" | "remove" | "manual" | "history" | "computers";

/** One entry's switch for approving root commands, and what its server has to be set up with. */
export function SudoHelperCard({ path, onSavePassword }: { path: string; onSavePassword: (password: string) => void }) {
  const [setup, setSetup] = useState<SudoSetup | null>(null);
  const [busy, setBusy] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updated, setUpdated] = useState(false);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [reconnect, setReconnect] = useState(true);
  const [justInstalled, setJustInstalled] = useState(false);
  const [menu, setMenu] = useState(false);
  /** An install or uninstall is running: its window stays. */
  const [working, setWorking] = useState(false);
  const [history, setHistory] = useState<SudoRecord[]>([]);
  const [error, setError] = useState("");

  const read = useCallback(() => {
    // Fails while the vault is locked, or outside the desktop app: the card then stays away.
    void Promise.resolve().then(() => sudoSetup(path)).then(setSetup).catch(() => setSetup(null));
    void Promise.resolve().then(() => sudoHistory(path)).then((got) => setHistory(got ?? [])).catch(() => setHistory([]));
  }, [path]);
  useEffect(() => { read(); return onSudoChanged(read); }, [read]);
  // "Running without asking" runs out on its own.
  const running = !!setup?.auto.length;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(read, 15_000);
    return () => clearInterval(t);
  }, [running, read]);

  if (!setup) return null;

  const change = async (on: boolean) => {
    setBusy(true);
    setError("");
    try {
      setSetup(await sudoWatch(path, on, on && reconnect));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  // The helper closes its connection to restart itself: not something that went wrong.
  const problem = updating ? "" : error || setup.problem;

  const update = async () => {
    setBusy(true);
    setUpdating(true);
    setUpdated(false);
    setError("");
    try {
      await sudoUpdate(path);
      // The listener reconnects on restart. Never re-enable a switch turned off during the update.
      await new Promise((r) => setTimeout(r, 8000));
      setSetup(await sudoSetup(path));
      setUpdated(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      setUpdating(false);
    }
  };
  const plain = "cursor-pointer rounded-md border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] px-2.5 py-1 text-xs font-medium text-[var(--color-text)] disabled:cursor-default disabled:opacity-50";
  const icon = "inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] text-[var(--color-text-muted)] hover:text-[var(--color-text)]";
  const muted = "m-0 text-xs text-[var(--color-text-muted)]";
  const enabled = setup.enabled || setup.watching;
  const there = setup.installed || setup.watching;
  const [status, state]: [React.ComponentProps<typeof StatusIcon>["state"], string] = updating
    ? ["connecting", "Updating the helper. Approve the command; it then restarts, which takes a few seconds."]
    : setup.watching
      ? ["connected", setup.reconnect ? "Connected. Approvals pause on lock and resume after unlock." : "Connected until the vault locks or Notiq closes."]
      : enabled
        ? [setup.paused ? "paused" : "connecting", setup.paused ? "Paused. Check the connection settings, then turn off and on again." : problem ? "Reconnecting automatically…" : "Connecting…"]
        : there
          ? ["offline", "Off. Turn on to approve this server's root commands here."]
          : ["unconfigured", "Not set up on this server."];
  const open = (which: Popup) => { setMenu(false); setPopup(which); };
  const confirmEnable = () => { setReconnect(true); open("enable"); };
  const close = () => {
    if (working) return;
    if (justInstalled) { setJustInstalled(false); confirmEnable(); }
    else setPopup(null);
  };

  const byHand = (command: string | null, remove: boolean) => command ? (
    <>
      <p className={`${muted} mt-1`}>
        In the provider's web console, logged in as root (not <span className="font-mono">su</span> from your agent's account), run:
      </p>
      <Command value={command} />
    </>
  ) : remove ? (
    <p className={`${muted} mt-1`}>As root on the server, from the helper's folder: <code className="font-mono">sh install.sh --remove</code></p>
  ) : (
    <>
      <ol className="m-0 mt-1 flex list-decimal flex-col gap-1 pl-4 text-xs text-[var(--color-text-muted)]">
        <li>Copy <span className="font-mono">sudo-helper/dist</span> to the server.</li>
        <li>As root itself, copy it where only root can write: <code className="break-all font-mono">cp -r FOLDER /root/notiq-helper && cd /root/notiq-helper</code></li>
        <li>Compare <code className="font-mono">sha256sum *</code> with the files on this computer.</li>
        <li>Run:</li>
      </ol>
      {setup.install ? <Command value={setup.install} /> : (
        <p className={`${muted} mt-1`}>
          install.sh with server id <span className="break-all font-mono">{setup.serverId}</span> and approval key <span className="break-all font-mono">{setup.approver}</span>
        </p>
      )}
    </>
  );

  /** Set up and uninstall are the same window: the button, and the way by hand folded under it. */
  const onServer = (remove: boolean) => {
    const note = !remove && <p className={muted}>Experimental: try it on a test server first.</p>;
    if (!setup.download) return <DialogBody>{byHand(remove ? null : setup.install, remove)}{note}</DialogBody>;
    return (
      <SudoInstall remove={remove} path={path} login={setup.login} passwordSaved={setup.passwordSaved} onSavePassword={onSavePassword}
                   onBusy={setWorking} onCancel={close} onInstalled={() => { read(); if (!remove) setJustInstalled(true); }}>
        {note}
      </SudoInstall>
    );
  };

  return (
    <Section title="Approve root commands" aside={
      <Toggle aria-label="Watch this server for root commands" value={enabled} disabled={busy} onChange={(v) => v ? confirmEnable() : void change(false)} />
    }>
      <p className={`${muted} flex items-start gap-2`}>
        <StatusIcon state={status} />
        {state}
      </p>
      {problem && <p role="alert" className="m-0 mt-2 text-xs text-[var(--color-danger,#dc2626)]">{problem}</p>}
      {updated && !problem && <p role="status" className={`${muted} mt-2`}>Helper updated.</p>}
      {setup.watching && setup.outdated && !updating && (
        <p className="m-0 mt-2 text-xs text-[var(--color-warning)]">
          The server's helper is older than this Notiq.{" "}
          {setup.download
            ? <button type="button" disabled={busy} onClick={() => void update()} className={plain}>Update it</button>
            : "Run install.sh from the new version on it."}
        </p>
      )}
      {setup.auto.length > 0 && (
        <div className="mt-2 rounded-md border border-[var(--color-border)] px-2 py-1.5 text-xs">
          <p className="m-0 font-medium">Running without asking</p>
          <ul className="m-0 mt-1 list-none p-0">
            {setup.auto.map((a) => (
              <li key={a.command} className="break-all">
                <code className="font-mono">{a.command}</code>
                <span className="text-[var(--color-text-muted)]"> · {a.runsLeft} left, {Math.ceil(a.secondsLeft / 60)} min</span>
              </li>
            ))}
          </ul>
          <button type="button" className="mt-1 cursor-pointer border-0 bg-transparent p-0 text-[var(--color-accent)] underline"
                  onClick={() => void sudoStopAuto(path).then(setSetup).catch((e) => setError(String(e)))}>
            Ask again
          </button>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!updating && !setup.watching && (!there || !!problem) && (
          <button type="button" onClick={() => open("setup")}
                  className="cursor-pointer rounded-md border-0 bg-[var(--color-primary)] px-3 py-1 text-xs font-semibold text-[var(--color-bg)] hover:bg-[var(--color-primary-hover)]">
            Set up server
          </button>
        )}
        {!updating && !setup.watching && (!there || !!problem) && setup.download && (
          <button type="button" className={plain} onClick={() => open("manual")}>By hand…</button>
        )}
        {history.length > 0 && <button type="button" className={plain} onClick={() => open("history")}>History ({history.length})</button>}
        {there && <button type="button" className={plain} onClick={() => open("computers")}>Computers</button>}
        {there && !updating && (
          <div className="ml-auto flex items-center gap-1.5">
            <Tooltip content="Uninstall the helper">
              <button type="button" aria-label="Uninstall the helper" onClick={() => open("remove")}
                      className={`${icon} !border-[var(--color-danger,#dc2626)] !text-[var(--color-danger,#dc2626)] hover:!bg-[var(--color-danger,#dc2626)] hover:!text-[var(--color-bg)]`}>
                <Trash2 size={14} aria-hidden />
              </button>
            </Tooltip>
            <div className="relative" onKeyDown={(e) => { if (e.key === "Escape") setMenu(false); }}
                 onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setMenu(false); }}>
              <Tooltip content="More" disabled={menu}>
                <button type="button" aria-label="Server helper" aria-haspopup="menu" aria-expanded={menu} className={icon}
                        onClick={() => setMenu(!menu)}>
                  <MoreHorizontal size={14} aria-hidden />
                </button>
              </Tooltip>
              {menu && (
                <div role="menu" className="absolute right-0 bottom-full z-10 mb-1.5 flex w-64 flex-col gap-0.5 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-1 shadow-xl">
                  {/* Kept within reach: what the server says its version is comes through the login's shell. */}
                  {setup.watching && setup.download && (
                    <Item icon={<RefreshCw size={14} />} hint="You approve it here" disabled={busy}
                          onClick={() => { setMenu(false); void update(); }}>Reinstall helper</Item>
                  )}
                  <Item icon={<KeyRound size={14} />} hint="Over SSH, with the sudo password" onClick={() => open("setup")}>Set up again</Item>
                  {setup.download && (
                    <Item icon={<Terminal size={14} />} hint="Commands for a root shell" onClick={() => open("manual")}>Do it by hand</Item>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {popup && (
        <Dialog title={{ enable: "Turn on root command approvals?", setup: "Set up the server", remove: "Uninstall the helper", manual: "By hand", history: "History", computers: "Computers that can approve" }[popup]}
                icon={{ enable: <ShieldCheck />, setup: <Terminal />, remove: <Trash2 />, manual: <Terminal />, history: <History />, computers: <Monitor /> }[popup]}
                iconTone={popup === "remove" ? "danger" : "primary"}
                size={popup === "history" ? "lg" : "md"} onClose={close} dismissable={!working} closeOnBackdrop={false}>
          {popup === "enable" && <>
            <DialogBody>
              {setup.target && <p className="m-0 mb-3 break-all font-mono text-sm font-semibold"><bdi>{setup.target}</bdi></p>}
              <p className="m-0 text-sm">Receive requests from this server over SSH on this computer. You still decide which commands to approve.</p>
              <p className="mb-0 mt-3 text-xs text-[var(--color-text-muted)]">
                Notiq retries network interruptions while unlocked. Locking the vault stops the connection and clears temporary approvals.
              </p>
              <p className="mb-0 mt-2 text-xs text-[var(--color-text-muted)]">
                {reconnect ? "Notiq will reconnect when you unlock this vault, including after restarting the app." : "You’ll need to turn this on again after locking the vault or restarting Notiq."}
              </p>
            </DialogBody>
            <DialogFooter divided start={
              <div className="flex items-center gap-2 text-xs font-medium">
                <Toggle aria-label="Reconnect after unlock" value={reconnect} onChange={setReconnect} size="sm" />
                Reconnect after unlock
              </div>
            }>
              <DialogButton cancel onClick={close}>Cancel</DialogButton>
              <DialogButton variant="primary" icon={<ShieldCheck size={14} />} onClick={() => { close(); void change(true); }}>Turn on</DialogButton>
            </DialogFooter>
          </>}
          {popup === "setup" && onServer(false)}
          {popup === "remove" && onServer(true)}
          {popup === "manual" && (
            <DialogBody>
              <p className="m-0 text-xs font-medium text-[var(--color-text)]">Install</p>
              {byHand(setup.download, false)}
              {there && (
                <>
                  <p className="m-0 mt-3 text-xs font-medium text-[var(--color-text)]">Uninstall</p>
                  {byHand(setup.removal, true)}
                </>
              )}
            </DialogBody>
          )}
          {popup === "history" && <DialogBody><SudoHistory records={history} /></DialogBody>}
          {popup === "computers" && <DialogBody><SudoDevices path={path} code={setup.code} /></DialogBody>}
        </Dialog>
      )}
    </Section>
  );
}

function Item({ children, icon, hint, disabled, onClick }: {
  children: React.ReactNode; icon: React.ReactNode; hint: string; disabled?: boolean; onClick: () => void;
}) {
  return (
    <button type="button" role="menuitem" disabled={disabled} onClick={onClick}
            className="flex cursor-pointer items-start gap-2.5 rounded-md border-0 bg-transparent px-2.5 py-1.5 text-left text-[var(--color-text)] hover:bg-[var(--color-bg-tertiary)] disabled:cursor-default disabled:opacity-50">
      <span aria-hidden className="mt-0.5 shrink-0 text-[var(--color-text-muted)]">{icon}</span>
      <span className="flex flex-col">
        <span className="text-xs font-medium">{children}</span>
        <span className="text-[11px] text-[var(--color-text-muted)]">{hint}</span>
      </span>
    </button>
  );
}

/** A command to copy: the button takes all of it, however much is in view. */
function Command({ value }: { value: string }) {
  return (
    <div className="mt-2 overflow-hidden rounded-md border border-[var(--color-border)] bg-[var(--color-bg)]">
      <div className="flex items-center justify-between border-b border-[var(--color-border)] py-0.5 pl-3 pr-1 text-[var(--color-text-muted)]">
        <span>Command</span>
        <CopyIconButton value={value} label="command" />
      </div>
      <code className="block max-h-28 overflow-auto break-all px-3 py-2 font-mono leading-relaxed">{value}</code>
    </div>
  );
}
