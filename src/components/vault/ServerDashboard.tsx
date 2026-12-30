import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { Clock, Cpu, HardDrive, KeyRound, Loader2, MemoryStick, RefreshCw, ServerOff, ShieldQuestion, SquareTerminal, TriangleAlert } from "lucide-react";
import { Dialog, DialogBody } from "../ui/Dialog";
import { StatusIcon } from "../ui/StatusIcon";
import { RowIconButton } from "./ListEditor";
import { newSessionId } from "../remote/panel/types";
import { SshAuthChoiceDialog } from "../terminal/SshAuthChoiceDialog";
import { useVaultStore } from "../../store/vaultStore";
import { vaultErrorMessage, vaultList, vaultReadFile } from "../../lib/vault";
import { ensureVaultDir } from "../../lib/vaultDir";
import { parseSecret } from "../../lib/secretEntry";
import { sshLabel, sshMethods } from "../../lib/sshConnect";
import { preferredAuth } from "../../lib/sshPreferredAuth";
import { requestSshSession } from "../../lib/sshTerminalRequest";
import { parseUnknownHost, sftpErrorMessage, type UnknownHost } from "../../lib/sftp";
import type { SshAuth } from "../../lib/sshEntry";
import { formatUptime, OVERVIEW_BUSY, overviewClose, overviewOpen, overviewPoll, usageTone, type ServerReading } from "../../lib/serverOverview";
import {
  DASHBOARD_POLL_MS, dashboardEntries, MAX_CONNECTING, runLimited, serverDashboard, summarize, worstPercent,
} from "../../lib/serverDashboard";

type State =
  | { kind: "loading" }
  | { kind: "setup"; why: string }
  | { kind: "choose" }
  | { kind: "waiting" }
  | { kind: "connecting" }
  | { kind: "live"; reading: ServerReading | null }
  | { kind: "trust"; host: UnknownHost }
  | { kind: "failed"; message: string }
  | { kind: "unsupported"; system: string };

interface Server { rel: string; path: string; name: string; label: string; methods: SshAuth[]; auth: SshAuth | null; state: State }

function busyResources(sum: ReturnType<typeof summarize>, criticalOnly = false) {
  const values = { CPU: sum.cpu, Memory: sum.memory, Disk: sum.disk?.pct };
  return Object.entries(values)
    .filter(([, pct]) => pct != null && (criticalOnly ? usageTone(pct) === "bad" : usageTone(pct) !== "ok"))
    .map(([name]) => name);
}

const TONE = { ok: "var(--color-success)", warn: "var(--color-warning)", bad: "var(--color-danger)" } as const;

/** The server dashboard, opened by `serverDashboard.open()`. */
export function ServerDashboard() {
  const open = useSyncExternalStore(serverDashboard.subscribe, serverDashboard.isOpen, serverDashboard.isOpen);
  return open ? <Board /> : null;
}

function Board() {
  const titleRef = useRef<HTMLSpanElement>(null);
  const [servers, setServers] = useState<Server[] | null>(null);
  const [error, setError] = useState("");
  const [choosing, setChoosing] = useState<Server | null>(null);
  const sids = useRef(new Map<string, number>());
  const busy = useRef(new Set<string>());
  const gone = useRef(false);
  const unlocked = useVaultStore((s) => s.unlocked);
  const close = useCallback(() => serverDashboard.close(), []);

  const patch = useCallback((rel: string, change: Partial<Server>) => {
    if (gone.current) return;
    setServers((list) => list?.map((s) => (s.rel === rel ? { ...s, ...change } : s)) ?? list);
  }, []);

  const disconnect = useCallback((rel: string) => {
    const id = sids.current.get(rel);
    sids.current.delete(rel);
    if (id) void overviewClose(id).catch(() => {});
  }, []);

  const poll = useCallback(async (rel: string) => {
    const id = sids.current.get(rel);
    if (!id || busy.current.has(rel)) return;
    busy.current.add(rel);
    try {
      const r = await overviewPoll(id);
      if (sids.current.get(rel) !== id) return;
      if (!r.supported) { disconnect(rel); patch(rel, { state: { kind: "unsupported", system: r.system } }); return; }
      patch(rel, { state: { kind: "live", reading: r } });
    } catch (e) {
      if (sids.current.get(rel) !== id) return;
      const m = sftpErrorMessage(e);
      if (m !== OVERVIEW_BUSY) { disconnect(rel); patch(rel, { state: { kind: "failed", message: m } }); }
    } finally { busy.current.delete(rel); }
  }, [disconnect, patch]);

  const connect = useCallback(async (s: Pick<Server, "rel" | "path">, auth: SshAuth, trust: UnknownHost | null = null) => {
    disconnect(s.rel);
    const id = newSessionId();
    sids.current.set(s.rel, id);
    patch(s.rel, { auth, state: { kind: "connecting" } });
    try {
      await overviewOpen(id, s.path, auth, trust);
      if (gone.current || sids.current.get(s.rel) !== id) { void overviewClose(id).catch(() => {}); return; }
      patch(s.rel, { state: { kind: "live", reading: null } });
      void poll(s.rel);
    } catch (e) {
      if (sids.current.get(s.rel) !== id) return;
      sids.current.delete(s.rel);
      const m = sftpErrorMessage(e);
      const host = parseUnknownHost(m);
      patch(s.rel, { state: host ? { kind: "trust", host } : { kind: "failed", message: m } });
    }
  }, [disconnect, patch, poll]);

  // Read the saved servers, then sign in to those that need no question, a few at a time.
  useEffect(() => {
    gone.current = false;
    void (async () => {
      if (!(await useVaultStore.getState().ensureUnlocked())) { close(); return; }
      try {
        const root = await ensureVaultDir();
        const list: Server[] = await Promise.all(dashboardEntries(await vaultList()).map(async ({ rel, name }) => {
          const path = `${root}/${rel}`;
          try {
            const entry = parseSecret("ssh", (await vaultReadFile(path)).content);
            const label = sshLabel(entry.fields);
            const methods = sshMethods(entry.fields);
            const title = entry.title.trim() || name;
            if (!label) return { rel, path, name: title, label, methods, auth: null, state: { kind: "setup", why: "No host saved yet." } as State };
            if (!methods.length) return { rel, path, name: title, label, methods, auth: null, state: { kind: "setup", why: "No password or private key saved." } as State };
            const auth = preferredAuth(path, methods);
            return { rel, path, name: title, label, methods, auth, state: (auth ? { kind: "waiting" } : { kind: "choose" }) as State };
          } catch (e) {
            return { rel, path, name, label: "", methods: [], auth: null, state: { kind: "failed", message: vaultErrorMessage(e) } as State };
          }
        }));
        if (gone.current) return;
        setServers(list);
        await runLimited(list.filter((s) => s.state.kind === "waiting").map((s) => () => connect(s, s.auth!)), MAX_CONNECTING);
      } catch (e) { if (!gone.current) setError(vaultErrorMessage(e)); }
    })();
    const all = sids.current;
    return () => { gone.current = true; for (const id of all.values()) void overviewClose(id).catch(() => {}); all.clear(); };
  }, [close, connect]);

  // Read every connected server now and then.
  useEffect(() => {
    const t = setInterval(() => { for (const rel of sids.current.keys()) void poll(rel); }, DASHBOARD_POLL_MS);
    return () => clearInterval(t);
  }, [poll]);

  // The vault locked or Notiq went to the tray: close (which disconnects everything).
  useEffect(() => { if (!unlocked) close(); }, [unlocked, close]);
  useEffect(() => {
    let off: (() => void) | undefined;
    let done = false;
    listen("vault-window-hidden", close).then((un) => { if (done) un(); else off = un; }).catch(() => {});
    return () => { done = true; off?.(); };
  }, [close]);

  const terminal = (s: Server, auth: SshAuth) => { close(); requestSshSession({ path: s.path, auth, title: s.name }); };
  const live = servers?.filter((s) => s.state.kind === "live").length ?? 0;
  const alerts = (servers ?? []).flatMap(({ state }) => {
    const issues = state.kind === "live" && state.reading ? busyResources(summarize(state.reading), true) : [];
    return issues.length ? [issues] : [];
  });
  const attention = alerts.length;

  return (
    <Dialog onClose={close} size={980} initialFocusRef={titleRef}
      title={<span ref={titleRef} tabIndex={-1} className="outline-none">Server dashboard</span>} icon={<Cpu size={16} />} data-testid="server-dashboard">
      <DialogBody>
        {error ? <p role="alert" className="py-8 text-center text-sm text-[var(--color-danger)]">{error}</p>
          : !servers ? <p className="flex items-center justify-center gap-2 py-10 text-sm text-[var(--color-text-muted)]"><Loader2 size={15} className="animate-spin" aria-hidden />Reading your servers…</p>
          : servers.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-10 text-center">
              <ServerOff size={22} aria-hidden className="text-[var(--color-text-muted)]" />
              <p className="text-sm font-medium">No saved servers yet</p>
              <p className="max-w-sm text-[12px] text-[var(--color-text-muted)]">Add an SSH entry to your vault (New → SSH server) and it shows up here with its CPU, memory and disks.</p>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-[12px] text-[var(--color-text-muted)]" aria-live="polite">
                {live} of {servers.length} online{attention ? ` · ${attention} need${attention === 1 ? "s" : ""} attention (${[...new Set(alerts.flat())].join(", ")})` : ""} · read every {DASHBOARD_POLL_MS / 1000} seconds while this is open
              </p>
              <ul className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,276px),1fr))]" aria-label="Servers">
                {servers.map((s) => (
                  <ServerCard key={s.rel} server={s}
                              onRetry={() => (s.auth ? void connect(s, s.auth) : setChoosing(s))}
                              onChoose={() => setChoosing(s)}
                              onTrust={(host) => s.auth && void connect(s, s.auth, host)}
                              onSkipTrust={() => patch(s.rel, { state: { kind: "failed", message: "Not connected: the server's key wasn't trusted." } })}
                              onTerminal={() => (s.auth ? terminal(s, s.auth) : setChoosing(s))} />
                ))}
              </ul>
            </div>
          )}
      </DialogBody>
      {choosing && (
        <SshAuthChoiceDialog name={choosing.name} label={choosing.label} entryKey={choosing.path}
                             onPick={(auth) => { const s = choosing; setChoosing(null); void connect(s, auth); }}
                             onClose={() => setChoosing(null)} />
      )}
    </Dialog>
  );
}

function Meter({ icon: Icon, label, pct, note }: { icon: typeof Cpu; label: string; pct: number | null; note?: string }) {
  const tone = pct === null ? "ok" : usageTone(pct);
  const text = pct === null ? "Measuring…" : `${Math.round(pct)}%`;
  return (
    <div className="flex flex-col gap-1 min-w-0" title={note}>
      <div className="flex items-center gap-1 text-[12px] text-[var(--color-text-muted)]">
        <Icon size={12} aria-hidden className="shrink-0" /><span className="truncate">{label}</span>
      </div>
      <span className={pct === null ? "text-[12px] truncate" : "text-[18px] font-semibold leading-6 tabular-nums"} style={tone === "ok" ? { color: "var(--color-text)" } : { color: TONE[tone] }}>{text}</span>
      <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct === null ? undefined : Math.round(pct)} aria-valuetext={note ? `${text}, ${note}` : text}
           className="h-1.5 overflow-hidden rounded-full bg-[var(--color-border)]">
        <div className="h-full transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${Math.max(0, Math.min(100, pct ?? 0))}%`, background: TONE[tone] }} />
      </div>
    </div>
  );
}

function ServerCard({ server: s, onRetry, onChoose, onTrust, onSkipTrust, onTerminal }: {
  server: Server; onRetry: () => void; onChoose: () => void; onTrust: (h: UnknownHost) => void; onSkipTrust: () => void; onTerminal: () => void;
}) {
  const st = s.state;
  const reading = st.kind === "live" ? st.reading : null;
  const sum = reading ? summarize(reading) : null;
  const high = sum ? busyResources(sum).join(", ") : "";
  const dot = st.kind === "live" ? (reading ? TONE[usageTone(worstPercent(sum!))] : "var(--color-success)")
    : st.kind === "failed" || st.kind === "unsupported" ? "var(--color-danger)"
    : st.kind === "trust" || st.kind === "choose" || st.kind === "setup" ? "var(--color-warning)" : "var(--color-text-muted)";
  const status = st.kind === "live" ? "Online" : st.kind === "connecting" || st.kind === "waiting" || st.kind === "loading" ? "Connecting"
    : st.kind === "failed" ? "Offline or sign-in failed" : st.kind === "unsupported" ? "No readings" : "Needs you";
  return (
    <li className="flex flex-col gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-4 min-w-0" data-server={s.rel} data-state={st.kind}>
      <div className="flex items-start gap-2 min-w-0">
        <div className="flex-1 min-w-0">
          <p className="truncate text-[14px] font-semibold" title={s.name}>{s.name}</p>
          <p className="truncate font-mono text-[12px] text-[var(--color-text-muted)]" title={reading?.hostname ?? s.label}>{reading?.hostname ?? s.label}</p>
        </div>
        <RowIconButton label={`Open ${s.name} in the terminal`} tooltip="Open in the terminal" icon={<SquareTerminal size={14} />} disabled={!s.methods.length || !s.label} onClick={onTerminal} />
      </div>

      <div className="inline-flex items-center gap-1.5 self-start rounded-md px-2 py-1 text-[12px] font-medium"
           style={{ color: dot, background: `color-mix(in srgb, ${dot} 9%, transparent)` }}>
        <StatusIcon inherit state={high ? "attention" : st.kind === "live" ? "connected"
          : st.kind === "failed" || st.kind === "unsupported" ? "offline"
          : st.kind === "connecting" || st.kind === "waiting" || st.kind === "loading" ? "connecting" : "attention"} />
        {high ? `High usage · ${high}` : status}
      </div>
      {st.kind === "live" && (
        <>
          <div className="grid grid-cols-3 gap-2">
            <Meter icon={Cpu} label="CPU" pct={sum?.cpu ?? null} note={reading?.cores ? `${reading.cores} cores` : undefined} />
            <Meter icon={MemoryStick} label="Memory" pct={sum?.memory ?? null} />
            <Meter icon={HardDrive} label="Disk" pct={sum?.disk?.pct ?? null} note={sum?.disk ? `fullest: ${sum.disk.mount}` : undefined} />
          </div>
          <p className="flex items-center gap-1.5 text-[12px] text-[var(--color-text-muted)] min-w-0">
            <Clock size={12} aria-hidden className="shrink-0" />
            <span className="truncate">{sum?.uptimeSecs != null ? `Up ${formatUptime(sum.uptimeSecs)}` : "Reading…"}{reading?.os ? ` · ${reading.os}` : ""}</span>
          </p>
        </>
      )}
      {(st.kind === "connecting" || st.kind === "waiting" || st.kind === "loading") && (
        <div aria-hidden className="grid grid-cols-3 gap-3">
          {[0, 1, 2].map((i) => <div key={i} className="h-6 rounded bg-[var(--color-bg-tertiary)] motion-safe:animate-pulse" />)}
        </div>
      )}
      {st.kind === "failed" && (
        <div className="flex items-start gap-2 text-[12px]">
          <TriangleAlert size={14} aria-hidden className="mt-0.5 shrink-0 text-[var(--color-danger)]" />
          <p className="flex-1 min-w-0 break-words text-[var(--color-text-muted)] line-clamp-3" title={st.message}>{st.message}</p>
          <button type="button" onClick={onRetry} className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-medium text-[var(--color-primary)] hover:bg-[var(--color-bg-tertiary)]">
            <RefreshCw size={12} aria-hidden />Retry
          </button>
        </div>
      )}
      {st.kind === "unsupported" && <p className="text-[12px] text-[var(--color-text-muted)]">Readings are for Linux servers; this one runs {st.system || "another system"}.</p>}
      {st.kind === "setup" && <p className="text-[12px] text-[var(--color-text-muted)]">{st.why} Open the entry to finish it.</p>}
      {st.kind === "choose" && (
        <button type="button" onClick={onChoose} className="inline-flex items-center gap-1.5 self-start rounded-md border border-[var(--color-border)] px-2.5 py-1 text-[12px] font-medium hover:bg-[var(--color-bg-tertiary)]">
          <KeyRound size={13} aria-hidden />Choose how to sign in
        </button>
      )}
      {st.kind === "trust" && (
        <div className="flex flex-col gap-2 text-[12px]" role="group" aria-label={`Trust ${s.name}?`}>
          <p className="flex items-center gap-1.5 font-medium"><ShieldQuestion size={14} aria-hidden className="text-[var(--color-warning)]" />{st.host.old ? "The key has changed: replace the saved one?" : "First connection: trust this key?"}</p>
          {st.host.old && <code className="break-all rounded bg-[var(--color-bg-tertiary)] px-2 py-1 font-mono text-[11px] line-through opacity-70">{st.host.old}</code>}
          <code className="break-all rounded bg-[var(--color-bg-tertiary)] px-2 py-1 font-mono text-[11px]">{st.host.alg} {st.host.fp}</code>
          <div className="flex gap-2">
            <button type="button" onClick={() => onTrust(st.host)} className="rounded-md bg-[var(--color-primary)] px-2.5 py-1 font-medium text-[var(--color-on-primary,#fff)] hover:opacity-90">{st.host.old ? "Replace and connect" : "Trust and connect"}</button>
            <button type="button" onClick={onSkipTrust} className="rounded-md px-2.5 py-1 hover:bg-[var(--color-bg-tertiary)]">{st.host.old ? "Keep saved key" : "Don't trust"}</button>
          </div>
        </div>
      )}
    </li>
  );
}
