import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeftRight, ArrowRight, Check, Copy, ExternalLink, Play, Settings2, Square, TriangleAlert } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { Spinner } from "../ui/Loading";
import { Tooltip } from "../ui/Tooltip";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  onSshTerminalChanged, SSH_TUNNEL_EVENT, sshTunnelRemove, sshTunnelStart, sshTunnelStatus, sshTunnelStop, tunnelProblem,
  type SshTunnelConfig, type SshTunnelStatus,
} from "../../lib/sshTerminal";

const muted = "text-xs text-[var(--color-text-muted)]";
/** The hosts the server can connect to: its own loopback address, written one of two ways. */
const HOST_CHOICES = [
  { value: "localhost", label: "localhost" },
  { value: "127.0.0.1", label: "127.0.0.1" },
];
const lead = "!p-0 h-8 w-8 justify-center shrink-0";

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
      if (mine === seq.current) setStatus(got);
    } catch {
      // Locked, or not the desktop app: what is on screen stays.
    }
  }, [path]);

  const apply = useCallback((next: SshTunnelStatus) => { seq.current += 1; setStatus(next); }, []);

  useEffect(() => { void refresh(); }, [refresh, unlocked]);
  useEffect(() => onSshTerminalChanged(() => { void refresh(); }, SSH_TUNNEL_EVENT), [refresh]);
  return { status, refresh, apply };
}

type Tunnel = ReturnType<typeof useSshTunnel>;

/**
 * The tunnel's buttons, for the card's top row. Never set up: one icon. Set up once: "Connect" with an edit button
 * beside it (it becomes "Disconnect" while it runs).
 */
export function TunnelButtons({ path, tunnel, blocked, why }: { path: string; tunnel: Tunnel; blocked: boolean; why: string | null }) {
  const { status, apply, refresh } = tunnel;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<"toggle" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  if (!status) return null;

  const saved = status.saved;
  const connecting = status.phase === "connecting";
  const on = status.phase === "on";

  const toggle = async () => {
    setBusy("toggle");
    setProblem(null);
    try {
      apply(on ? await sshTunnelStop(path) : await sshTunnelStart(path));
    } catch (e) {
      setProblem(String(e));
      void refresh();
    } finally {
      setBusy(null);
    }
  };

  const dialog = editing && (
    <TunnelDialog path={path} saved={saved} running={on} onDone={(next) => { if (next) apply(next); setEditing(false); }} />
  );

  if (!saved) {
    return (
      <>
        <Tooltip content="Set up a tunnel" description={why ?? "Open a port on this PC that leads to a port on the server."}>
          <Button size="sm" aria-label="Set up a tunnel" icon={<ArrowLeftRight size={15} />} disabled={blocked} loading={connecting} loadingText=""
                  className={`${lead} border border-[var(--color-border)]`} onClick={() => setEditing(true)} />
        </Tooltip>
        {dialog}
      </>
    );
  }

  const address = `${saved.host}:${saved.port}`;
  return (
    <>
      <div role="group" aria-label="Tunnel" data-ssh-tunnel-group=""
           className={`inline-flex h-8 shrink-0 items-stretch overflow-hidden rounded-md border ${on ? "border-[var(--color-success)]/40 bg-[var(--color-success)]/10" : "border-[var(--color-border)]"}`}>
        <Tooltip content={on ? "Disconnect tunnel" : "Connect tunnel"}
                 description={why ?? (on ? `Closes 127.0.0.1:${(status.running ?? saved).localPort}.` : `Opens 127.0.0.1:${saved.localPort}, which leads to ${address} on the server.`)}>
          <Button size="sm" aria-label={on ? "Disconnect tunnel" : "Connect tunnel"} aria-pressed={on}
                  icon={on ? <Square size={12} /> : <Play size={12} />}
                  loading={connecting || busy === "toggle"} loadingText={connecting ? "Connecting" : on ? "Closing" : "Connecting"}
                  disabled={blocked} onClick={() => { void toggle(); }}
                  className={`h-full rounded-none px-2.5 ${on ? "!text-[var(--color-success)]" : ""}`}>
            {on ? "Disconnect" : "Connect"}
          </Button>
        </Tooltip>
        <span aria-hidden className="w-px self-stretch bg-[var(--color-border)]" />
        <Tooltip content="Edit tunnel" description="Change the ports, or remove the tunnel.">
          <Button size="sm" aria-label="Edit tunnel settings" icon={<Settings2 size={14} />} disabled={blocked || connecting}
                  className="h-full w-8 !p-0 justify-center rounded-none" onClick={() => setEditing(true)} />
        </Tooltip>
      </div>
      {problem && <span role="alert" className="basis-full text-xs text-[var(--color-danger)]">{problem}</span>}
      {dialog}
    </>
  );
}

/** What the tunnel is doing now, as a line in the card. Nothing while it is off. */
export function TunnelLine({ status }: { status: SshTunnelStatus | null }) {
  const { copied, copy } = useCopyToClipboard();
  if (!status || !status.phase) return null;
  const run = status.running;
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
  if (!run) return null;
  const local = `127.0.0.1:${run.localPort}`;
  return (
    <div className="flex flex-col gap-1.5" data-ssh-tunnel-line="on">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border border-[var(--color-border)] px-3 py-2">
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-[var(--color-success)]" />
        <div role="status" className="flex-[1_1_12rem] min-w-0 text-xs">
          <p className="font-semibold">Tunnel open</p>
          <p className={`${muted} break-all`}>
            <code className="font-mono text-[var(--color-text)]">{local}</code> leads to <code className="font-mono text-[var(--color-text)]">{run.host}:{run.port}</code> on the server
          </p>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Tooltip content={copied ? "Copied" : "Copy address"} description={local}>
            <Button size="sm" aria-label={copied ? "Address copied" : "Copy tunnel address"} className="!p-0 h-7 w-7 justify-center shrink-0"
                    icon={copied ? <Check size={13} style={{ color: "var(--color-success)" }} /> : <Copy size={13} />}
                    onClick={() => { void copy(local); }} />
          </Tooltip>
          <Tooltip content="Open in browser" description={`Opens http://localhost:${run.localPort}. Only for web pages.`}>
            <Button size="sm" aria-label="Open tunnel in browser" icon={<ExternalLink size={13} />} className="!p-0 h-7 w-7 justify-center shrink-0"
                    onClick={() => { void openUrl(`http://localhost:${run.localPort}`).catch(() => {}); }} />
          </Tooltip>
        </div>
      </div>
      {status.note && (
        <p className="flex items-start gap-1.5 text-xs text-[var(--color-warning)]" data-ssh-tunnel-note="">
          <TriangleAlert size={13} className="mt-px shrink-0" aria-hidden />
          <span className="min-w-0">{status.note}</span>
        </p>
      )}
      <p className={muted}>Any program or web page on this PC can use it, with no login. It closes when you lock the vault or quit Notiq.</p>
    </div>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 min-w-0">
      <label htmlFor={id} className="text-xs font-medium">{label}</label>
      {children}
      {hint && <p className={muted}>{hint}</p>}
    </div>
  );
}

/** Set up or change the tunnel. The settings are kept once it connects. */
function TunnelDialog({ path, saved, running, onDone }: {
  path: string; saved: SshTunnelConfig | null; running: boolean; onDone: (next: SshTunnelStatus | null) => void;
}) {
  const [localPort, setLocalPort] = useState(saved ? String(saved.localPort) : "");
  const [host, setHost] = useState(saved?.host ?? "localhost");
  const [port, setPort] = useState(saved ? String(saved.port) : "");
  /** Until the person types a port for this PC, it follows the server's. */
  const [followed, setFollowed] = useState(!saved);
  const [working, setWorking] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const draft = { localPort, host, port };
  const problem = tunnelProblem(draft);
  const digits = (v: string) => v.replace(/\D/g, "").slice(0, 5);
  // A field is marked once it has text that cannot work (an empty one is only "not filled in yet").
  const okPort = (v: string) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 65535;
  const { copied, copy } = useCopyToClipboard();
  // A tunnel saved earlier with another host still shows it.
  const hostOptions = HOST_CHOICES.some((o) => o.value === host) ? HOST_CHOICES : [{ value: host, label: host }, ...HOST_CHOICES];
  const urlReady = okPort(localPort) && !!localPort;
  const url = `http://localhost:${localPort}`;
  const bad = { local: !!localPort && !okPort(localPort), port: !!port && !okPort(port) };

  const save = async () => {
    if (problem || working) return;
    setWorking("save");
    setError(null);
    try {
      const next = await sshTunnelStart(path, { localPort: Number(localPort), host: host.trim().replace(/^\[|\]$/g, ""), port: Number(port) });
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
    <Dialog title={saved ? "Edit tunnel" : "Set up a tunnel"} icon={<ArrowLeftRight size={16} />} size={520}
            dismissable={!working} onClose={() => onDone(null)} onSubmit={(e) => { e.preventDefault(); void save(); }}
            data-testid="ssh-tunnel-dialog">
      <DialogBody
        message="Reach a service on the server through a port on this PC.">
        <div className="mt-3 flex flex-col gap-2">
          <div className="grid grid-cols-[6rem_auto_minmax(0,1fr)_auto_6rem] items-end gap-x-2">
            <Field id="ssh-tunnel-port" label="This PC">
              <Input id="ssh-tunnel-port" inputMode="numeric" autoComplete="off" spellCheck={false} className="font-mono" value={localPort}
                     placeholder="8080" autoFocus aria-invalid={bad.local || undefined} title="A free port on this PC, 1 to 65535"
                     onChange={(e) => { setFollowed(false); setLocalPort(digits(e.target.value)); setError(null); }} />
            </Field>
            <ArrowRight size={14} aria-hidden className="mb-2.5 shrink-0 text-[var(--color-text-muted)]" />
            <Field id="ssh-tunnel-host" label="Server host">
              <Select aria-label="Server host" value={host} options={hostOptions} onChange={(v) => { setHost(v); setError(null); }} />
            </Field>
            <span aria-hidden className="mb-1.5 shrink-0 text-[var(--color-text-muted)]">:</span>
            <Field id="ssh-tunnel-server-port" label="Server port">
              <Input id="ssh-tunnel-server-port" inputMode="numeric" autoComplete="off" spellCheck={false} className="font-mono" value={port}
                     placeholder="3000" aria-invalid={bad.port || undefined} title="The port the service listens on, 1 to 65535"
                     onChange={(e) => { const v = digits(e.target.value); setPort(v); if (followed) setLocalPort(v); setError(null); }} />
            </Field>
          </div>
          {error && <p role="alert" className="text-xs text-[var(--color-danger)]">{error}</p>}
          {!error && (bad.local || bad.port)
            ? <p role="alert" className="text-xs text-[var(--color-danger)]" data-ssh-tunnel-problem="">{problem}</p>
            : <p className={muted}>Every program on this PC can use this port without a password. Forward only what you trust.</p>}
          {urlReady && (
            <div className="flex items-center gap-2 rounded-md border border-[var(--color-border)] px-2.5 py-1.5" data-ssh-tunnel-url="">
              <span className={muted}>Local URL</span>
              <code className="min-w-0 flex-1 truncate text-xs font-mono">{url}</code>
              <Tooltip content={copied ? "Copied" : "Copy URL"} description="Paste it in a browser on this PC to open the server’s service.">
                <Button type="button" size="sm" aria-label={copied ? "URL copied" : "Copy URL"} className="!p-0 h-7 w-7 justify-center shrink-0"
                        icon={copied ? <Check size={13} style={{ color: "var(--color-success)" }} /> : <Copy size={13} />}
                        onClick={() => { void copy(url); }} />
              </Tooltip>
              <Tooltip content="Open in browser" description="Works for web pages. Open it once the tunnel is connected.">
                <Button type="button" size="sm" aria-label="Open URL in browser" icon={<ExternalLink size={13} />} className="!p-0 h-7 w-7 justify-center shrink-0"
                        onClick={() => { void openUrl(url).catch(() => {}); }} />
              </Tooltip>
            </div>
          )}
        </div>
      </DialogBody>
      <DialogFooter start={saved ? (
        <DialogButton variant="danger" loading={working === "remove"} disabled={!!working} onClick={() => { void remove(); }}>Remove</DialogButton>
      ) : undefined}>
        <DialogButton cancel disabled={!!working} onClick={() => onDone(null)}>Cancel</DialogButton>
        <DialogButton variant="primary" type="submit" loading={working === "save"} loadingText="Connecting…" disabled={!!problem || !!working}>
          {saved && running ? "Save & reconnect" : "Save & connect"}
        </DialogButton>
      </DialogFooter>
    </Dialog>
  );
}
