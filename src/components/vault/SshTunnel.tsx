import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeftRight, ArrowRight, Check, Copy, Save, Trash2, ExternalLink, Play, Plus, Settings2, Square, TriangleAlert, X } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { Spinner } from "../ui/Loading";
import { Tooltip } from "../ui/Tooltip";
import { StatusIcon } from "../ui/StatusIcon";
import { Toggle } from "../ui/Toggle";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  onSshTerminalChanged, SSH_TUNNEL_EVENT, sshTunnelCloseOne, sshTunnelRemove, sshTunnelSave, sshTunnelStart, sshTunnelStatus, sshTunnelStop, tunnelsProblem, MAX_TUNNELS_PER_ENTRY,
  type SshTunnelConfig, type SshTunnelStatus,
} from "../../lib/sshTerminal";

const muted = "text-xs text-[var(--color-text-muted)]";
/** The hosts the server can connect to: its own loopback address, written one of two ways. */
const HOST_CHOICES = [
  { value: "localhost", label: "localhost" },
  { value: "127.0.0.1", label: "127.0.0.1" },
];
const tunnelLabels = {
  connected: "Connected",
  offline: "Offline",
  new: "New tunnel",
  pending: "In use · Changes apply on the next connection",
};
const lead = "!p-0 h-8 w-8 justify-center shrink-0";

/** The lists are always lists, whatever came back. */
function tidy(s: SshTunnelStatus): SshTunnelStatus {
  return { ...s, saved: Array.isArray(s?.saved) ? s.saved : [], running: Array.isArray(s?.running) ? s.running : [], notes: Array.isArray(s?.notes) ? s.notes : [] };
}

/** The tunnel's state, kept fresh while the card is on screen. */
export function useSshTunnel(path: string | undefined, unlocked: boolean) {
  const [status, setStatus] = useState<SshTunnelStatus | null>(null);
  /** Goes up with every read and write, so an older answer never replaces a newer one. */
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    if (!path) return;
    const mine = ++seq.current;
    try {
      const got = await sshTunnelStatus(path);
      if (mine === seq.current) setStatus(tidy(got));
    } catch {
      // Locked, or not the desktop app: what is on screen stays.
    }
  }, [path]);

  const apply = useCallback((next: SshTunnelStatus) => { seq.current += 1; setStatus(tidy(next)); }, []);

  useEffect(() => { void refresh(); }, [refresh, unlocked]);
  useEffect(() => onSshTerminalChanged(() => { void refresh(); }, SSH_TUNNEL_EVENT), [refresh]);
  return { status, refresh, apply };
}

type Tunnel = ReturnType<typeof useSshTunnel>;

/** "8080" for one tunnel, "8080, 8081" for two... for the tooltips. */
const portsOf = (list: SshTunnelConfig[]) => list.map((c) => c.localPort).join(", ");

/**
 * The tunnels' buttons, for the card's top row. Never set up: one icon. Set up once: "Connect" with an edit button
 * beside it (it becomes "Disconnect" while it runs). With several, Connect asks which to open; Disconnect closes them all.
 */
export function TunnelButtons({ path, tunnel, blocked, why }: { path: string; tunnel: Tunnel; blocked: boolean; why: string | null }) {
  const { status, apply, refresh } = tunnel;
  const [editing, setEditing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<"toggle" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!status) return null;

  const saved = status.saved;
  const connecting = status.phase === "connecting";
  const on = status.phase === "on";

  /** `only`: the local ports to open, when the person chose some of several. */
  const toggle = async (only?: number[]) => {
    setBusy("toggle");
    setProblem(null);
    try {
      apply(on ? await sshTunnelStop(path) : await sshTunnelStart(path, undefined, undefined, only));
    } catch (e) {
      setProblem(String(e));
      void refresh();
    } finally {
      setBusy(null);
    }
  };

  const dialog = editing && (
    <TunnelDialog path={path} saved={saved} keepOnLock={status.keepOnLock !== false} running={on ? status.running : []} onDone={(next) => { if (next) apply(next); setEditing(false); }} />
  );

  const picker = choosing && (
    <TunnelPicker saved={saved} onCancel={() => setChoosing(false)} onConnect={(only) => { setChoosing(false); void toggle(only); }} />
  );

  if (saved.length === 0) {
    return (
      <>
        <Tooltip content="Set up a tunnel" description={why ?? "Open ports on this PC that lead to ports on the server."}>
          <Button size="sm" aria-label="Set up a tunnel" icon={<ArrowLeftRight size={15} />} disabled={blocked} loading={connecting} loadingText=""
                  className={`${lead} border border-[var(--color-border)]`} onClick={() => setEditing(true)} />
        </Tooltip>
        {dialog}
      </>
    );
  }

  const many = saved.length > 1;
  const address = many ? `${saved.length} ports on the server` : `${saved[0].host}:${saved[0].port}`;
  return (
    <>
      <div role="group" aria-label="Tunnel" data-ssh-tunnel-group=""
           className={`inline-flex h-8 shrink-0 items-stretch overflow-hidden rounded-md border ${on ? "border-[var(--color-success)]/40 bg-[var(--color-success)]/10" : "border-[var(--color-border)]"}`}>
        <Tooltip content={on ? "Disconnect tunnel" : "Connect tunnel"}
                 description={why ?? (on ? `Closes port ${portsOf(status.running.length ? status.running : saved)} on this PC.` : `Opens port ${portsOf(saved)} on this PC, which lead${many ? "" : "s"} to ${address}.`)}>
          <Button size="sm" aria-label={on ? "Disconnect tunnel" : "Connect tunnel"} aria-pressed={on}
                  icon={on ? <Square size={12} /> : <Play size={12} />}
                  loading={connecting || busy === "toggle"} loadingText={connecting ? "Connecting" : on ? "Closing" : "Connecting"}
                  disabled={blocked} onClick={() => { if (!on && many) setChoosing(true); else void toggle(); }}
                  className={`h-full rounded-none px-2.5 ${on ? "!text-[var(--color-success)]" : ""}`}>
            {on ? "Disconnect" : "Connect"}
          </Button>
        </Tooltip>
        <span aria-hidden className="w-px self-stretch bg-[var(--color-border)]" />
        <Tooltip content="Edit tunnel" description="Change the ports, or remove the tunnels.">
          <Button size="sm" aria-label="Edit tunnel settings" icon={<Settings2 size={14} />} disabled={blocked || connecting}
                  className="h-full w-8 !p-0 justify-center rounded-none" onClick={() => setEditing(true)} />
        </Tooltip>
      </div>
      {problem && <span role="alert" className="basis-full text-xs text-[var(--color-danger)]">{problem}</span>}
      {dialog}
      {picker}
    </>
  );
}

/** Asks which of an entry's saved tunnels to open this time; the others stay saved and off. */
function TunnelPicker({ saved, onCancel, onConnect }: { saved: SshTunnelConfig[]; onCancel: () => void; onConnect: (only: number[] | undefined) => void }) {
  const [chosen, setChosen] = useState<Set<number>>(() => new Set(saved.map((c) => c.localPort)));
  const flip = (port: number, on: boolean) => setChosen((cur) => { const next = new Set(cur); if (on) next.add(port); else next.delete(port); return next; });
  const all = chosen.size === saved.length;
  return (
    <Dialog title="Connect tunnels" icon={<ArrowLeftRight size={16} />} size={460} onClose={onCancel}
            onSubmit={(e) => { e.preventDefault(); if (chosen.size) onConnect(all ? undefined : [...chosen]); }}
            data-testid="ssh-tunnel-picker">
      <DialogBody message="Choose which tunnels to open now.">
        <ul className="mt-3 flex flex-col divide-y divide-[var(--color-border)]/60" aria-label="Tunnels">
          {saved.map((c) => (
            <li key={c.localPort} data-ssh-tunnel-pick={c.localPort}>
              <label className="flex cursor-pointer items-center justify-between gap-3 py-2 text-xs">
                <span className="min-w-0 break-all">
                  <code className="font-mono text-[var(--color-text)]">127.0.0.1:{c.localPort}</code>
                  <span className="text-[var(--color-text-muted)]"> leads to </span>
                  <code className="font-mono text-[var(--color-text)]">{c.host}:{c.port}</code>
                </span>
                <Toggle size="sm" value={chosen.has(c.localPort)} onChange={(v) => flip(c.localPort, v)} aria-label={`Open port ${c.localPort}`} />
              </label>
            </li>
          ))}
        </ul>
        <p className={`${muted} mt-2`}>Every program on this PC can use an open port without a password.</p>
      </DialogBody>
      <DialogFooter start={(
        <button type="button" className="text-xs font-medium text-[var(--color-primary)] hover:underline"
                onClick={() => setChosen(all ? new Set() : new Set(saved.map((c) => c.localPort)))}>
          {all ? "Select none" : "Select all"}
        </button>
      )}>
        <DialogButton cancel onClick={onCancel}>Cancel</DialogButton>
        <DialogButton variant="primary" icon={<Play size={13} />} type="submit" disabled={chosen.size === 0}>
          {chosen.size === 1 ? "Connect 1 tunnel" : `Connect ${chosen.size} tunnels`}
        </DialogButton>
      </DialogFooter>
    </Dialog>
  );
}

/** What the tunnels are doing now, as lines in the card. Nothing while they are off. */
export function TunnelLine({ path, tunnel }: { path: string; tunnel: Tunnel }) {
  const { status, apply, refresh } = tunnel;
  const { copied, copy } = useCopyToClipboard();
  const [closing, setClosing] = useState<number | null>(null);
  if (!status || !status.phase) return null;
  /** Closes just this tunnel; the others go on. */
  const close = async (localPort: number) => {
    setClosing(localPort);
    try { apply(await sshTunnelCloseOne(path, localPort)); } catch { void refresh(); } finally { setClosing(null); }
  };
  if (status.phase === "connecting") {
    return (
      <p role="status" className={`flex items-center gap-2 ${muted}`} data-ssh-tunnel-line="connecting">
        <Spinner size={12} />
        <span>Connecting the tunnel…</span>
      </p>
    );
  }
  if (status.phase === "error") {
    return (
      <p role="alert" className="flex items-start gap-1.5 text-xs text-[var(--color-danger)]" data-ssh-tunnel-line="error">
        <TriangleAlert size={13} className="mt-px shrink-0" aria-hidden />
        <span className="min-w-0">Tunnel stopped. {status.error}</span>
      </p>
    );
  }
  const run = status.running;
  if (run.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5" data-ssh-tunnel-line="on">
      <div className="flex flex-col rounded-lg border border-[var(--color-border)]">
        <p role="status" className="flex items-center gap-2 px-3 pt-2 text-xs font-semibold">
          <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-[var(--color-success)]" />
          {run.length === 1 ? "Tunnel open" : `${run.length} tunnels open`}
        </p>
        <ul className="flex flex-col divide-y divide-[var(--color-border)]/60 px-3 pb-1">
          {run.map((c, i) => {
            const local = `127.0.0.1:${c.localPort}`;
            const note = status.notes[i];
            return (
              <li key={`${c.localPort}-${i}`} className="flex flex-col gap-1 py-1.5" data-ssh-tunnel-row={c.localPort}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <p className={`${muted} flex-[1_1_12rem] min-w-0 break-all`}>
                    <code className="font-mono text-[var(--color-text)]">{local}</code> leads to <code className="font-mono text-[var(--color-text)]">{c.host}:{c.port}</code>
                  </p>
                  <div className="ml-auto flex items-center gap-1">
                    <Tooltip content={copied ? "Copied" : "Copy address"} description={local}>
                      <Button type="button" size="sm" aria-label={run.length > 1 ? `Copy tunnel address ${i + 1}` : copied ? "Address copied" : "Copy tunnel address"}
                              className="!p-0 h-7 w-7 justify-center shrink-0"
                              icon={copied ? <Check size={13} style={{ color: "var(--color-success)" }} /> : <Copy size={13} />}
                              onClick={() => { void copy(local); }} />
                    </Tooltip>
                    <Tooltip content="Open in browser" description={`Opens http://localhost:${c.localPort}. Only for web pages.`}>
                      <Button type="button" size="sm" aria-label={run.length > 1 ? `Open tunnel ${i + 1} in browser` : "Open tunnel in browser"} icon={<ExternalLink size={13} />}
                              className="!p-0 h-7 w-7 justify-center shrink-0" onClick={() => { void openUrl(`http://localhost:${c.localPort}`).catch(() => {}); }} />
                    </Tooltip>
                    <Tooltip content="Close this tunnel" description={run.length > 1 ? "The others stay open." : "Closes the connection to the server."}>
                      <Button type="button" size="sm" aria-label={run.length > 1 ? `Close tunnel ${i + 1}` : "Close tunnel"} icon={<Square size={11} />}
                              loading={closing === c.localPort} loadingText="" className="!p-0 h-7 w-7 justify-center shrink-0 hover:!text-[var(--color-danger)]"
                              onClick={() => { void close(c.localPort); }} />
                    </Tooltip>
                  </div>
                </div>
                {note && (
                  <p className="flex items-start gap-1.5 text-xs text-[var(--color-warning)]" data-ssh-tunnel-note="">
                    <TriangleAlert size={13} className="mt-px shrink-0" aria-hidden />
                    <span className="min-w-0">{note}</span>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      <p className={muted}>Every program on this PC can use {run.length === 1 ? "this port" : "these ports"} without a password. {run.length === 1 ? "It closes" : "They close"} when you stop {run.length === 1 ? "it" : "them"} or quit Notiq, or when the vault locks if you chose that.</p>
    </div>
  );
}

/** One tunnel as typed in the dialog (ports as text, so a half-typed number is fine). */
type Row = { key: number; localPort: string; host: string; port: string; followed: boolean; selected: boolean; fresh: boolean };

const okPort = (v: string) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 65535;
const digits = (v: string) => v.replace(/\D/g, "").slice(0, 5);
/** Element ids: the first tunnel keeps the plain ones. */
const suffix = (i: number) => (i === 0 ? "" : `-${i + 1}`);

/** Selection belongs to the draft row, even when its port changes or another row is removed. */
function TunnelDialog({ path, saved, keepOnLock, running, onDone }: {
  path: string; saved: SshTunnelConfig[]; keepOnLock: boolean; running: SshTunnelConfig[]; onDone: (next: SshTunnelStatus | null) => void;
}) {
  const nextKey = useRef(0);
  const blank = (): Row => ({ key: nextKey.current++, localPort: "", host: "localhost", port: "", followed: true, selected: true, fresh: true });
  const [rows, setRows] = useState<Row[]>(() => (saved.length
    ? saved.map((c) => ({ key: nextKey.current++, localPort: String(c.localPort), host: c.host, port: String(c.port), followed: false, selected: false, fresh: false }))
    : [blank()]));
  const list = useRef<HTMLUListElement>(null);
  const addRow = () => {
    const row = blank();
    setRows(rs => [...rs, row]);
    requestAnimationFrame(() => {
      const last = list.current?.lastElementChild;
      last?.querySelector<HTMLInputElement>('input[inputmode="numeric"]')?.focus();
      last?.scrollIntoView?.({ block: "nearest" });
    });
  };
  const [working, setWorking] = useState<"save" | "connect" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keep, setKeep] = useState(keepOnLock);
  const { copied, copy } = useCopyToClipboard();
  const problem = tunnelsProblem(rows);
  const many = rows.length > 1;

  const change = (i: number, patch: Partial<Row>) => { setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r))); setError(null); };
  // Until the person types a port for this PC, it follows the server's.
  const setServerPort = (i: number, v: string) => change(i, rows[i].followed ? { port: v, localPort: v } : { port: v });
  const hostOptions = (host: string) => (HOST_CHOICES.some((o) => o.value === host) ? HOST_CHOICES : [{ value: host, label: host }, ...HOST_CHOICES]);
  /** A mark on what cannot work (an empty field is only "not filled in yet"). */
  const bad = (r: Row) => ({ local: !!r.localPort && !okPort(r.localPort), port: !!r.port && !okPort(r.port) });
  const clash = (r: Row, i: number) => !!r.localPort && rows.some((o, k) => k !== i && o.localPort === r.localPort);
  const marked = rows.some((r, i) => bad(r).local || bad(r).port || clash(r, i));

  const active = (r: Row) => running.find(c => c.localPort === Number(r.localPort));
  const available = rows.filter(r => !active(r));
  const selected = available.filter(r => r.selected).map(r => Number(r.localPort));
  const all = selected.length === available.length;
  const pending = running.filter(c => !rows.some(r =>
    Number(r.localPort) === c.localPort && r.host === c.host && Number(r.port) === c.port));

  const save = async (connect: boolean) => {
    if (problem || working) return;
    if (connect && !selected.length) return;
    setWorking(connect ? "connect" : "save");
    setError(null);
    try {
      const config = rows.map((r) => ({ localPort: Number(r.localPort), host: r.host.trim().replace(/^\[|\]$/g, ""), port: Number(r.port) }));
      const next = connect
        ? await sshTunnelStart(path, config, keep, selected.length === rows.length ? undefined : selected)
        : await sshTunnelSave(path, config, keep);
      onDone(next);
    } catch (e) {
      setError(String(e));
      setWorking(null);
    }
  };

  const remove = async () => {
    setWorking("remove");
    setError(null);
    try {
      onDone(await sshTunnelRemove(path));
    } catch (e) {
      setError(String(e));
      setWorking(null);
    }
  };

  return (
    <Dialog title={saved.length ? (saved.length > 1 ? "Edit tunnels" : "Edit tunnel") : "Set up a tunnel"} icon={<ArrowLeftRight size={16} />} size={720}
            dismissable={!working} onClose={() => onDone(null)} onSubmit={(e) => { e.preventDefault(); void save(selected.length > 0); }}
            className="[&_.dlg-footer]:flex-wrap [&_.dlg-footer-start]:shrink-0" data-testid="ssh-tunnel-dialog">
      <DialogBody message="Select the tunnels to connect now. Open tunnels stay connected.">
        <div className="mt-3 flex flex-col gap-2">
          {/* A list of lines: wide, each tunnel is one line under shared column titles; narrow, each stacks and carries its own titles. */}
          <div className="@container">
            <div role="presentation" aria-hidden className="mb-1.5 hidden grid-cols-[5rem_1rem_minmax(0,1fr)_0.5rem_5rem_2.5rem_6rem_2.5rem] gap-x-2 text-[11px] font-medium text-[var(--color-text-muted)] @xl:grid">
              <span>This PC</span><span /><span>Server host</span><span /><span>Server port</span><span className="text-center">Status</span><span /><span className="text-right">Select</span>
            </div>
            {/* The padding (and the matching negative margin) leaves room for the focus ring, which the scroll area would clip. */}
            <ul ref={list} className="-mx-1 -my-1 flex max-h-[min(22rem,55vh)] flex-col overflow-y-auto px-1 py-1" aria-label="Tunnels">
              {rows.map((r, i) => {
                const b = bad(r);
                const live = active(r);
                const state = live ? (pending.includes(live) ? "pending" : "connected") : r.fresh ? "new" : "offline";
                const url = `http://localhost:${r.localPort}`;
                const ready = okPort(r.localPort);
                const label = "mb-1 block text-[11px] font-medium text-[var(--color-text-muted)] @xl:sr-only";
                return (
                  <li key={r.key} data-ssh-tunnel-form-row={i}
                      className="grid grid-cols-2 items-end gap-x-3 gap-y-2 border-t border-[var(--color-border)]/60 py-3 first:border-t-0 first:pt-0 last:pb-0 @xl:grid-cols-[5rem_1rem_minmax(0,1fr)_0.5rem_5rem_2.5rem_6rem_2.5rem] @xl:items-center @xl:gap-x-2 @xl:border-t-0 @xl:py-1 @xl:first:pt-0">
                    <div className="order-1 @xl:order-none">
                      <label htmlFor={`ssh-tunnel-port${suffix(i)}`} className={label}>This PC</label>
                      <Input id={`ssh-tunnel-port${suffix(i)}`} inputMode="numeric" autoComplete="off" spellCheck={false} className="font-mono" value={r.localPort}
                             placeholder="8080" autoFocus={i === 0} aria-invalid={b.local || clash(r, i) || undefined} title="A free port on this PC, 1 to 65535"
                             onChange={(e) => change(i, { localPort: digits(e.target.value), followed: false })} />
                    </div>
                    <ArrowRight size={14} aria-hidden className="hidden justify-self-center text-[var(--color-text-muted)] @xl:block" />
                    <div className="order-3 col-span-2 @xl:order-none @xl:col-span-1">
                      <label htmlFor={`ssh-tunnel-host${suffix(i)}`} className={label}>Server host</label>
                      <Select aria-label={i === 0 ? "Server host" : `Server host ${i + 1}`} value={r.host} options={hostOptions(r.host)}
                              triggerStyle={{ minWidth: 0, width: "100%", height: 32, padding: "0 10px" }} onChange={(v) => change(i, { host: v })} />
                    </div>
                    <span aria-hidden className="hidden justify-self-center text-[var(--color-text-muted)] @xl:block">:</span>
                    <div className="order-2 @xl:order-none">
                      <label htmlFor={`ssh-tunnel-server-port${suffix(i)}`} className={label}>Server port</label>
                      <Input id={`ssh-tunnel-server-port${suffix(i)}`} inputMode="numeric" autoComplete="off" spellCheck={false} className="font-mono" value={r.port}
                             placeholder="3000" aria-invalid={b.port || undefined} title="The port the service listens on, 1 to 65535"
                             onChange={(e) => setServerPort(i, digits(e.target.value))} />
                    </div>
                    <span className="inline-flex @xl:justify-center">
                      <StatusIcon state={state} label={tunnelLabels[state]} />
                    </span>
                    <div className="order-4 col-span-2 flex items-center justify-end gap-0.5 @xl:order-none @xl:col-span-1">
                      <Tooltip content={copied ? "Copied" : "Copy URL"} description={ready ? url : "Fill in the port on this PC first."}>
                        <Button type="button" size="sm" aria-label={i === 0 ? (copied ? "URL copied" : "Copy URL") : `Copy URL ${i + 1}`} disabled={!ready}
                                className="!p-0 h-7 w-7 justify-center shrink-0 !border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                                icon={copied ? <Check size={13} style={{ color: "var(--color-success)" }} /> : <Copy size={13} />}
                                onClick={() => { void copy(url); }} />
                      </Tooltip>
                      <Tooltip content="Open in browser" description="Works for web pages, once the tunnel is connected.">
                        <Button type="button" size="sm" aria-label={i === 0 ? "Open URL in browser" : `Open URL ${i + 1} in browser`} disabled={!ready}
                                className="!p-0 h-7 w-7 justify-center shrink-0 !border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                                icon={<ExternalLink size={13} />} onClick={() => { void openUrl(url).catch(() => {}); }} />
                      </Tooltip>
                      <Tooltip content="Remove this tunnel">
                        <Button type="button" size="sm" aria-label={`Remove tunnel ${i + 1}`} disabled={!many}
                                className={`!p-0 h-7 w-7 justify-center shrink-0 !border-transparent text-[var(--color-text-muted)] hover:!text-[var(--color-danger)] ${many ? "" : "invisible"}`}
                                icon={<X size={13} />} onClick={() => { setRows((rs) => rs.filter((_, k) => k !== i)); setError(null); }} />
                      </Tooltip>
                    </div>
                    <Toggle size="sm" className="justify-self-end self-center" aria-label={`Connect tunnel ${i + 1}`}
                            disabled={!!live || !!working} value={!live && r.selected}
                            onChange={selected => change(i, { selected })} />
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="flex items-center justify-between gap-3">
            <button type="button" disabled={!!working || rows.length >= MAX_TUNNELS_PER_ENTRY} onClick={addRow}
                    className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs font-medium text-[var(--color-primary)] hover:bg-[var(--color-bg-tertiary)] disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-primary)]">
              <Plus size={13} aria-hidden /> Add tunnel
            </button>
            {available.length > 0 && (
              <button type="button" className="ml-auto text-xs font-medium text-[var(--color-primary)] hover:underline" disabled={!!working}
                      onClick={() => setRows(rs => rs.map(r => ({ ...r, selected: !active(r) && !all })))}>
                {all ? "Select none" : "Select all"}
              </button>
            )}
            <span className={`${muted} tabular-nums`}>{rows.length} of {MAX_TUNNELS_PER_ENTRY}</span>
          </div>
          {pending.length > 0 && <p className={muted}>Port {portsOf(pending)} will keep its current destination until you close it. Edits apply on the next connection.</p>}
          {error && <p role="alert" className="text-xs text-[var(--color-danger)]">{error}</p>}
          {!error && marked && problem
            ? <p role="alert" className="text-xs text-[var(--color-danger)]" data-ssh-tunnel-problem="">{problem}</p>
            : <p className={muted}>Every program on this PC can use {many ? "these ports" : "this port"} without a password. Forward only what you trust.</p>}
        </div>
      </DialogBody>
      <DialogFooter start={(
        <div className="flex shrink-0 items-center gap-3">
          <Tooltip content="Keep open when the vault locks"
                   description={keep ? "Stays connected after an idle timeout or lock, until you disconnect or quit Notiq." : "Closes as soon as the vault locks. Connect again after unlocking."}>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[var(--color-text)]">
              <Toggle size="sm" value={keep} onChange={setKeep} disabled={!!working} aria-label="Keep open when the vault locks" />
              Keep open on lock
            </label>
          </Tooltip>
          {saved.length > 0 && <DialogButton variant="danger" icon={<Trash2 size={14} />} loading={working === "remove"} disabled={!!working} onClick={() => { void remove(); }}>Remove</DialogButton>}
        </div>
      )}>
        <DialogButton cancel disabled={!!working} onClick={() => onDone(null)}>Cancel</DialogButton>
        <DialogButton type="button" icon={<Save size={14} />} loading={working === "save"} loadingText="Saving…" disabled={!!problem || !!working}
                      onClick={() => { void save(false); }}>Save only</DialogButton>
        <DialogButton variant="primary" icon={<Play size={13} />} type="submit" loading={working === "connect"} loadingText="Connecting…" disabled={!selected.length || !!problem || !!working}>
          Save &amp; connect ({selected.length})
        </DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
