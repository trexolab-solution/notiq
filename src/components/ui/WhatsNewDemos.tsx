import { useEffect, useState } from "react";
import {
  ArrowLeftRight, Check, Cloud, KeyRound, Plus, Download, File, FileText, Folder, Globe, ImagePlus, Loader2, Lock, Play, Puzzle, RotateCw, ShieldCheck,
  Smartphone, Sparkles, Square, Trash2, Wifi, X,
} from "lucide-react";
import type { DemoId } from "../../config/whatsNew";

/**
 * The small animated pictures of "What's New". Each one is a loop of a few steps (the picture changes a little
 * every moment), drawn from the app's own colours, with made-up names only. They are decoration: the slide's text
 * says everything, so they are hidden from screen readers. With "reduce motion" they stand still on the last step.
 */

function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** 0, 1, … `steps - 1`, one step each `ms`, a pause on the last, then again. Still on the last when motion is reduced. */
export function useLoop(steps: number, ms = 1300, hold = 2600): number {
  const [step, setStep] = useState(() => (reducedMotion() ? steps - 1 : 0));
  useEffect(() => {
    if (reducedMotion()) { setStep(steps - 1); return; }
    let i = 0;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      i = i + 1 >= steps ? 0 : i + 1;
      setStep(i);
      timer = setTimeout(next, i === steps - 1 ? hold : ms);
    };
    timer = setTimeout(next, ms);
    return () => clearTimeout(timer);
  }, [steps, ms, hold]);
  return step;
}

const on = (flag: boolean) => (flag ? "" : undefined);

function Window({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="wn-win">
      <div className="wn-bar"><i /><i /><i /><span>{title}</span></div>
      {children}
    </div>
  );
}

function RemoteEditorDemo() {
  const step = useLoop(3, 950);
  return (
    <Window title="Files · Demo server / site">
      <div className="wn-term">
        <p className="wn-card-title"><FileText size={14}/> server.ts</p>
        <div className="wn-fade" data-on={on(step >= 1)}>
          <p><span className="wn-dim">1  </span>const port = <span className="wn-ok">3000</span>;</p>
          <p><span className="wn-dim">2  </span>app.listen(port);<span className="wn-caret" data-on=""/></p>
        </div>
        <p className="wn-fade wn-ok" data-on={on(step >= 2)}>✓ Opened with the built-in editor</p>
      </div>
    </Window>
  );
}

function ApprovalConnectionDemo({ reconnect }: { reconnect: boolean }) {
  const step = useLoop(3, 1100);
  return (
    <div className="wn-center">
      <div className="wn-card wn-card--big" data-on="">
        <p className="wn-card-title"><ShieldCheck size={15}/> Approve root commands</p>
        <p className="wn-dim">Demo server</p>
        <div className="wn-actions">
          {reconnect ? <>
            <span>SSH</span>
            <span className="wn-primary" data-done={on(step === 2)}>
              {step === 0 ? <X size={13}/> : step === 1 ? <RotateCw className="wn-spin" size={13}/> : <Wifi size={13}/>}
              {["Disconnected", "Reconnecting…", "Listening for requests"][step]}
            </span>
          </> : <>
            <span>{step ? <Check size={13} className="wn-ok"/> : <Square size={12}/>} Reconnect after unlock</span>
            <span className="wn-primary" data-done={on(step === 2)}>{step === 2 ? "On" : "Turn on"}</span>
          </>}
        </div>
      </div>
    </div>
  );
}

function TerminalDemo() {
  const s = useLoop(5);
  return (
    <Window title="PowerShell">
      <div className="wn-term">
        <p>
          <span className="wn-dim">PS C:\Users\alice&gt;</span>{" "}
          <span className="wn-typed" data-on={on(s >= 1)}>ssh demo-server</span>
          <span className="wn-caret" data-on={on(s < 3)} />
        </p>
        <p className="wn-fade" data-on={on(s >= 3)}>Welcome to Ubuntu 24.04 LTS</p>
        <p className="wn-fade" data-on={on(s >= 3)}>
          <span className="wn-ok">alice@demo-server:~$</span><span className="wn-caret" data-on={on(s >= 3)} />
        </p>
      </div>
      <div className="wn-card wn-card--float" data-on={on(s === 2)}>
        <p className="wn-card-title"><ShieldCheck size={13} aria-hidden /> Notiq asks first</p>
        <p className="wn-dim">Allow this connection?</p>
        <div className="wn-actions"><span>Deny</span><span className="wn-primary" data-pressed={on(s === 2)}>Allow</span></div>
      </div>
    </Window>
  );
}

function ApproveDemo() {
  const s = useLoop(4, 1500);
  return (
    <div className="wn-center">
      <div className="wn-card wn-card--big" data-on="">
        <p className="wn-card-title"><ShieldCheck size={14} aria-hidden /> Allow this connection?</p>
        <dl className="wn-rows">
          <div><dt>Entry</dt><dd>Demo server</dd></div>
          <div><dt>Server</dt><dd>alice@demo.example.com:22</dd></div>
          <div className="wn-row-hint" data-on={on(s >= 1)}><dt>Started by</dt><dd>PowerShell (Windows Terminal)</dd></div>
        </dl>
        <div className="wn-actions">
          <span>Deny</span>
          <span className="wn-primary" data-pressed={on(s === 2)} data-done={on(s >= 3)}>
            {s >= 3 ? <><Check size={12} aria-hidden /> Allowed</> : "Allow"}
          </span>
        </div>
      </div>
    </div>
  );
}

function TunnelDemo() {
  const s = useLoop(5, 1400);
  const connected = s >= 2;
  return (
    <div className="wn-tunnel">
      <div className="wn-node">
        <span className="wn-node-title">This PC</span>
        <code>127.0.0.1:8080</code>
      </div>
      <div className="wn-pipe" data-on={on(connected)} aria-hidden>
        <span /><span /><span />
      </div>
      <div className="wn-node">
        <span className="wn-node-title">Server</span>
        <code>localhost:3000</code>
      </div>
      <div className="wn-tunnel-bar">
        <span className="wn-group" data-on={on(connected)}>
          <span className="wn-group-main">
            {s === 1 ? <>Connecting…</> : connected ? <><Square size={10} aria-hidden /> Disconnect</> : <><Play size={10} aria-hidden /> Connect</>}
          </span>
          <span className="wn-group-edit"><ArrowLeftRight size={11} aria-hidden /></span>
        </span>
        <span className="wn-browser wn-fade" data-on={on(s >= 3)}><Globe size={11} aria-hidden /> localhost:8080 · Demo app</span>
      </div>
    </div>
  );
}

function UpdateDemo() {
  const s = useLoop(5, 1400);
  return (
    <Window title="Notiq">
      <div className="wn-update">
        <div className="wn-pillrow">
          <span className="wn-pill wn-fade" data-on={on(s >= 3)}><RotateCw size={11} aria-hidden /> Restart to update</span>
        </div>
        <div className="wn-card wn-card--wide" data-on="">
          <p className="wn-card-title"><Download size={13} aria-hidden /> Version 0.22.0</p>
          <ul className="wn-notes">
            <li>Tunnels from the SSH entry</li>
            <li>Updates download in the background</li>
          </ul>
          <div className="wn-progress" aria-hidden><span data-step={Math.min(s, 3)} /></div>
          <p className="wn-dim wn-status">
            {s === 0 ? "Update available" : s < 3 ? "Downloading in the background…" : "Downloaded and ready"}
          </p>
        </div>
      </div>
    </Window>
  );
}

/** Pasting a screenshot, deleting with progress, the Trash following along. */
function FilesDemo() {
  const s = useLoop(6, 1300);
  return (
    <Window title="Demo server · /home/alice/site">
      <ul className="wn-list">
        <li><Folder size={12} aria-hidden /> assets</li>
        <li><FileText size={12} aria-hidden /> index.html <em>2 KB</em></li>
        <li className="wn-fade" data-on={on(s >= 1 && s < 5)} data-new={on(s === 1 || s === 2)}><ImagePlus size={12} aria-hidden /> screenshot.png <em>86 KB</em></li>
        <li className="wn-fade" data-on={on(s < 4)} data-busy={on(s === 3)}>
          {s === 3 ? <Loader2 size={12} className="wn-spin" aria-hidden /> : <File size={12} aria-hidden />} old-notes.txt <em>1 KB</em>
        </li>
      </ul>
      <p className="wn-statusbar">
        {s === 0 ? "3 items" : s <= 2 ? "Pasted: screenshot.png" : s === 3 ? "Moving to the Trash…" : "Moved to the Trash"}
        <span className="wn-trashchip" data-on={on(s >= 4)}><Trash2 size={11} aria-hidden /> 1</span>
      </p>
    </Window>
  );
}

function EditorDemo() {
  const s = useLoop(4, 1500);
  return (
    <Window title="Notiq">
      <div className="wn-split">
        <div className="wn-pane">
          <p className="wn-tabs"><b>notes.md</b><span>todo.md</span></p>
          <p className="wn-code"><span className="wn-ok"># </span>Trip plan</p>
          <p className="wn-code wn-dim">- book hotel</p>
          <p className="wn-code wn-dim">- **pack** bag</p>
        </div>
        <div className="wn-pane wn-preview">
          <h4>Trip plan</h4>
          <p>• book hotel</p>
          <p>• <b>pack</b> bag</p>
        </div>
      </div>
      <div className="wn-chat wn-fade" data-on={on(s >= 2)}>
        <Sparkles size={12} aria-hidden /> <span className="wn-typed2" data-on={on(s >= 3)}>Summarise my notes</span>
      </div>
    </Window>
  );
}

function VaultDemo() {
  const s = useLoop(5, 1400);
  return (
    <div className="wn-vault">
      <div className="wn-device" data-on="">
        <p className="wn-card-title"><Lock size={13} aria-hidden /> Vault</p>
        <ul className="wn-list wn-list--tight"><li>Demo bank <em>login</em></li><li>web-server <em>SSH key</em></li></ul>
      </div>
      <div className="wn-pipe" data-on={on(s >= 1)} aria-hidden><span /><span /><span /></div>
      <div className="wn-cloud" data-on={on(s >= 1)}><Cloud size={20} aria-hidden /><span>Your Google Drive</span></div>
      <div className="wn-pipe" data-on={on(s >= 2)} aria-hidden><span /><span /><span /></div>
      <div className="wn-device wn-device--phone wn-fade" data-on={on(s >= 3)}>
        <Smartphone size={13} aria-hidden /><span>Demo bank</span><span className="wn-primary-chip">Copy</span>
      </div>
    </div>
  );
}

function ServersDemo() {
  const s = useLoop(4, 1500);
  return (
    <div className="wn-two">
      <div className="wn-win wn-win--half" data-on={on(s >= 1)}>
        <div className="wn-bar"><i /><i /><i /><span>Terminal</span></div>
        <div className="wn-term wn-term--sm"><p className="wn-ok">alice@demo-server:~$</p><p className="wn-dim">ls site</p><p>index.html</p></div>
      </div>
      <div className="wn-win wn-win--half" data-on={on(s >= 2)}>
        <div className="wn-bar"><i /><i /><i /><span>Files</span></div>
        <ul className="wn-list wn-list--tight"><li><Folder size={12} aria-hidden /> site</li><li><FileText size={12} aria-hidden /> index.html</li></ul>
      </div>
    </div>
  );
}

function AutofillDemo() {
  const s = useLoop(5, 1400);
  return (
    <div className="wn-center">
      <div className="wn-win wn-win--browser">
        <div className="wn-bar"><i /><i /><i /><span>demo-bank.example</span><Puzzle size={11} aria-hidden className="wn-ext" data-on={on(s >= 1 && s < 4)} /></div>
        <div className="wn-form">
          <span className="wn-input" data-filled={on(s >= 3)}>{s >= 3 ? "alice" : ""}</span>
          <span className="wn-input" data-filled={on(s >= 3)}>{s >= 3 ? "••••••••" : ""}</span>
        </div>
        <div className="wn-card wn-card--float" data-on={on(s === 2)}>
          <p className="wn-card-title"><ShieldCheck size={13} aria-hidden /> Fill this login?</p>
          <div className="wn-actions"><span>No</span><span className="wn-primary" data-pressed={on(s === 2)}>Fill</span></div>
        </div>
      </div>
    </div>
  );
}

function ShareDemo() {
  const s = useLoop(4, 1500);
  return (
    <div className="wn-vault">
      <div className="wn-device" data-on=""><p className="wn-card-title"><Wifi size={13} aria-hidden /> Phone Share</p><code>192.168.1.20</code></div>
      <div className="wn-pipe" data-on={on(s >= 1)} aria-hidden><span /><span /><span /></div>
      <div className="wn-device wn-device--phone" data-on={on(s >= 1)}><Smartphone size={13} aria-hidden /><span>photo.jpg</span><span className="wn-primary-chip wn-fade" data-on={on(s >= 2)}>Saved</span></div>
    </div>
  );
}

/** Several tunnels opening together on one connection, then one of them closed from its row. */
function TunnelsDemo() {
  const s = useLoop(6, 1100);
  const rows = [["4630", "4630"], ["4631", "4631"], ["8080", "3000"]];
  return (
    <Window title="Demo server · Tunnels">
      <p className="wn-multi-head"><span className="wn-dot-on" data-on={on(s >= 1)} aria-hidden />{s >= 1 ? (s >= 5 ? "2 tunnels open" : "3 tunnels open") : "Not connected"}</p>
      <ul className="wn-multi">
        {rows.map(([local, remote], i) => (
          <li key={local} data-on={on(s >= 1 + (i === 0 ? 0 : i === 1 ? 1 : 2) && !(i === 1 && s >= 5))} data-closed={on(i === 1 && s >= 5)}>
            <code>127.0.0.1:{local}</code>
            <ArrowLeftRight size={11} aria-hidden />
            <code>localhost:{remote}</code>
            <span className="wn-multi-x" data-hot={on(i === 1 && s === 4)} aria-hidden><X size={11} /></span>
          </li>
        ))}
      </ul>
    </Window>
  );
}

/** The provider cards: add a custom provider, it appears already saved and selected. */
function ProvidersDemo() {
  const s = useLoop(5, 1200);
  const cards: Array<{ name: string; host: string; note: string; custom?: boolean; show: boolean; picked: boolean }> = [
    { name: "Ollama Cloud", host: "ollama.com", note: "Key saved", show: true, picked: s < 4 },
    { name: "NVIDIA NIM", host: "integrate.api.nvidia.com", note: "Needs a key", show: true, picked: false },
    { name: "Groq", host: "api.groq.com", note: "Key saved", custom: true, show: s >= 2, picked: s >= 4 },
  ];
  return (
    <Window title="Settings · AI · Provider">
      <div className="wn-prov">
        {cards.map((c) => (
          <div key={c.name} className="wn-prov-card wn-fade" data-on={on(c.show)} data-picked={on(c.picked)}>
            <p><b>{c.name}</b>{c.custom && <span className="wn-prov-tag">Custom</span>}{c.picked && <Check size={11} aria-hidden />}</p>
            <code>{c.host}</code>
            <span className="wn-dim">{c.note === "Key saved" ? <KeyRound size={10} aria-hidden /> : null} {c.note}</span>
          </div>
        ))}
        <div className="wn-prov-add" data-hot={on(s === 1)}><Plus size={12} aria-hidden /> Add custom provider</div>
      </div>
    </Window>
  );
}

/** Ghost text appearing after a half-typed line, then accepted with Tab. */
function AutocompleteDemo() {
  const s = useLoop(5, 1300);
  return (
    <Window title="cart.ts">
      <div className="wn-term wn-code">
        <p className="wn-dim">function total(items: Item[]) {"{"}</p>
        <p>
          {"  "}return items.reduce(
          <span className="wn-ghost" data-on={on(s >= 2)} data-accepted={on(s >= 4)}>(sum, i) =&gt; sum + i.price, 0);</span>
          <span className="wn-caret" data-on={on(s < 2)} />
        </p>
        <p className="wn-dim">{"}"}</p>
        <p className="wn-ac-hint wn-fade" data-on={on(s === 3)}><span className="wn-primary-chip">Tab</span> accept</p>
      </div>
    </Window>
  );
}

/** Every saved server in one grid; the readings move, one server is busy. */
function DashboardDemo() {
  const s = useLoop(4, 1200);
  const rows: Array<{ name: string; cpu: number[]; mem: number; disk: number; up: string }> = [
    { name: "Demo web", cpu: [12, 18, 15, 22], mem: 41, disk: 63, up: "12 days" },
    { name: "Demo db", cpu: [35, 48, 62, 91], mem: 72, disk: 94, up: "3 days" },
    { name: "Demo cache", cpu: [4, 6, 5, 7], mem: 28, disk: 31, up: "40 days" },
  ];
  const tone = (v: number) => (v >= 90 ? "bad" : v >= 75 ? "warn" : "ok");
  return (
    <Window title="Server dashboard">
      <div className="wn-dash">
        {rows.map((r) => {
          const cpu = r.cpu[s];
          return (
            <div key={r.name} className="wn-dash-card" data-tone={tone(Math.max(cpu, r.mem, r.disk))}>
              <p><i aria-hidden /> <b>{r.name}</b></p>
              {([["CPU", cpu], ["RAM", r.mem], ["Disk", r.disk]] as const).map(([k, v]) => (
                <div key={k} className="wn-dash-meter"><span>{k}</span><em><s data-tone={tone(v)} style={{ width: `${v}%` }} /></em><span>{v}%</span></div>
              ))}
              <span className="wn-dim">Up {r.up}</span>
            </div>
          );
        })}
      </div>
    </Window>
  );
}

/** This PC beside the server: Sync uploads what is new or changed. */
function DualPaneDemo() {
  const s = useLoop(5, 1100);
  const local = [["index.html", "changed"], ["app.css", "same"], ["logo.png", "new"]] as const;
  return (
    <Window title="Demo server · Files">
      <div className="wn-dual">
        <div>
          <p className="wn-dual-head">This PC</p>
          {local.map(([n, st]) => (
            <p key={n} className="wn-dual-row" data-hot={on(s >= 1 && s < 4 && st !== "same")}>
              <File size={11} aria-hidden /> {n}{s >= 1 && s < 4 && st !== "same" && <em>{st}</em>}
            </p>
          ))}
          <p className="wn-dual-btn" data-hot={on(s === 2)}><RotateCw size={10} aria-hidden /> Sync to server</p>
        </div>
        <div>
          <p className="wn-dual-head">/var/www</p>
          {local.filter(([, st]) => st !== "new" || s >= 4).map(([n]) => (
            <p key={n} className="wn-dual-row" data-done={on(s >= 4 && n !== "app.css")}>
              <File size={11} aria-hidden /> {n}{s >= 4 && n !== "app.css" && <Check size={10} aria-hidden />}
            </p>
          ))}
        </div>
      </div>
    </Window>
  );
}

/** A QR code on a web page, scanned from the extension, saved to a login in Notiq. */
function QrScanDemo() {
  const s = useLoop(5, 1200);
  const cells = "1110111010110101101110101011101101011101100110111011100101110101".split("");
  return (
    <Window title="example.com · Two-step setup">
      <div className="wn-qr">
        <div className="wn-qr-code" data-scan={on(s === 1 || s === 2)}>
          {cells.map((c, i) => <i key={i} data-on={on(c === "1")} />)}
        </div>
        <div className="wn-qr-side">
          <p className="wn-qr-btn" data-hot={on(s === 1)}><Puzzle size={11} aria-hidden /> Scan QR</p>
          <p className="wn-fade wn-dim" data-on={on(s >= 2)}>Found Example · demo@example.com</p>
          <div className="wn-card wn-fade" data-on={on(s >= 3)}>
            <p className="wn-card-title"><ShieldCheck size={12} aria-hidden /> Add 2FA code?</p>
            <p className="wn-dim">Example login</p>
            <div className="wn-actions"><span className="wn-primary" data-done={on(s >= 4)}>{s >= 4 ? <><Check size={10} aria-hidden /> Added</> : "Add to login"}</span></div>
          </div>
        </div>
      </div>
    </Window>
  );
}

/** Ctrl+K: one box for notes, vault entries, servers and commands. */
function SwitcherDemo() {
  const s = useLoop(5, 1000);
  const typed = ["", "d", "de", "dem", "demo"][s];
  const rows: Array<[string, string, React.ReactNode]> = [
    ["Demo server", "Servers", <Play key="p" size={11} aria-hidden />],
    ["Demo notes", "Vault · Note", <FileText key="f" size={11} aria-hidden />],
    ["Demo login", "Vault · Login", <KeyRound key="k" size={11} aria-hidden />],
  ];
  return (
    <Window title="Notiq">
      <div className="wn-switch">
        <p className="wn-switch-input"><span className="wn-primary-chip">Ctrl+K</span> {typed}<span className="wn-caret" data-on="" /></p>
        {rows.map(([n, g, icon], i) => (
          <p key={n} className="wn-switch-row wn-fade" data-on={on(s >= 2 + Math.min(i, 2) - (i ? 1 : 0))} data-active={on(i === 0 && s >= 2)}>
            {icon} <b>{n}</b> <span className="wn-dim">{g}</span>
          </p>
        ))}
      </div>
    </Window>
  );
}

/** Under a note, the notes that link to it. */
function BacklinksDemo() {
  const s = useLoop(4, 1300);
  return (
    <Window title="Release plan.md">
      <div className="wn-term wn-back">
        <p><b># Release plan</b></p>
        <p className="wn-dim">Ship the dashboard, then the switcher.</p>
        <div className="wn-back-box wn-fade" data-on={on(s >= 1)}>
          <p className="wn-back-head">Linked from 2 notes</p>
          <p className="wn-fade" data-on={on(s >= 2)}><b>Weekly notes</b> <span className="wn-dim">see Release plan for dates</span></p>
          <p className="wn-fade" data-on={on(s >= 3)}><b>Ideas</b> <span className="wn-dim">after Release plan is done</span></p>
        </div>
      </div>
    </Window>
  );
}

/** The folder tree: open a folder, drop an item on it. */
function FileTreeDemo() {
  const s = useLoop(5, 1300);
  return (
    <Window title="Demo server">
      <div className="wn-term">
        <p><Folder size={11} aria-hidden /> home</p>
        <p className="wn-fade" data-on={on(s >= 1)}>&nbsp;&nbsp;<Folder size={11} aria-hidden /> site {s >= 3 && <span className="wn-ok">+ report.pdf</span>}</p>
        <p className="wn-fade" data-on={on(s >= 1)}>&nbsp;&nbsp;<Folder size={11} aria-hidden /> backups</p>
        <p className="wn-fade wn-dim" data-on={on(s >= 2 && s < 3)}><Check size={10} aria-hidden /> report.pdf → site</p>
      </div>
    </Window>
  );
}

/** Copy and paste on the server, and a drop on this PC's pane. */
function FileCopyDemo() {
  const s = useLoop(5, 1300);
  return (
    <Window title="Demo server · This PC">
      <ul className="wn-list">
        <li><FileText size={12} aria-hidden /> index.html <em>2 KB</em></li>
        <li className="wn-fade" data-on={on(s >= 2)} data-new={on(s === 2)}><FileText size={12} aria-hidden /> index (2).html <em>2 KB</em></li>
        <li className="wn-fade" data-on={on(s >= 4)} data-new={on(s === 4)}><Download size={12} aria-hidden /> This PC: index.html <em>2 KB</em></li>
      </ul>
      <p className="wn-statusbar">{s < 1 ? "Ctrl+C" : s < 3 ? "Ctrl+V: copied on the server" : "Dropped on this PC: downloaded"}</p>
    </Window>
  );
}

/** F5 in the file manager: only the folder reloads. */
function RefreshDemo() {
  const s = useLoop(4, 1300);
  return (
    <Window title="Demo server · /home/alice/site">
      <ul className="wn-list">
        <li><Folder size={12} aria-hidden /> assets</li>
        <li><FileText size={12} aria-hidden /> index.html <em>2 KB</em></li>
        <li className="wn-fade" data-on={on(s >= 2)} data-new={on(s === 2)}><FileText size={12} aria-hidden /> report.pdf <em>310 KB</em></li>
      </ul>
      <p className="wn-statusbar">
        <span className="wn-primary-chip">F5</span>{" "}
        {s === 0 ? "3 items" : s === 1 ? "Refreshing…" : "Refreshed: new file found"}
        {s === 1 && <Loader2 size={11} className="wn-spin" aria-hidden />}
      </p>
    </Window>
  );
}

/** Regenerate: one dialog, REPLACE typed once, the old key removed or kept. */
function RegenKeyDemo() {
  const s = useLoop(5, 1300);
  return (
    <Window title="Regenerate SSH key">
      <div className="wn-term">
        <p className="wn-dim">Servers that trust the current key will refuse the new one until you add it.</p>
        <p><span className="wn-dim">Type REPLACE:</span> <span className="wn-typed" data-on={on(s >= 1)}>REPLACE</span><span className="wn-caret" data-on={on(s < 2)} /></p>
        <p className="wn-fade" data-on={on(s >= 2)}><span className="wn-ok">[x]</span> Remove the old key</p>
        <div className="wn-actions"><span className="wn-primary" data-done={on(s >= 4)}>{s >= 4 ? <><Check size={10} aria-hidden /> New key ready</> : "Regenerate key"}</span></div>
      </div>
    </Window>
  );
}

/** Saving a protected file: Notiq asks once, then it just saves. */
function AdminFileDemo() {
  const s = useLoop(5, 1300);
  return (
    <Window title="hosts">
      <div className="wn-term">
        <p>127.0.0.1  localhost</p>
        <p className="wn-fade" data-on={on(s >= 1)}>127.0.0.1  demo.test</p>
        <div className="wn-card wn-fade" data-on={on(s === 2 || s === 3)}>
          <p className="wn-card-title"><ShieldCheck size={12} aria-hidden /> Save as administrator?</p>
          <div className="wn-actions"><span className="wn-primary" data-done={on(s === 3)}>{s === 3 ? <><Check size={10} aria-hidden /> Allowed</> : "Allow"}</span></div>
        </div>
        <p className="wn-fade wn-ok" data-on={on(s >= 4)}>Saved</p>
      </div>
    </Window>
  );
}

/** ssh refuses the config, Notiq fixes the permissions, ssh works. */
function SshFixDemo() {
  const s = useLoop(5, 1300);
  return (
    <Window title="Notiq · SSH">
      <div className="wn-term">
        <p className="wn-dim">ssh demo-server</p>
        <p className="wn-fade" data-on={on(s >= 1)}>Bad permissions on .ssh/config</p>
        <div className="wn-card wn-fade" data-on={on(s >= 2)}>
          <p className="wn-card-title"><Lock size={12} aria-hidden /> SSH is blocked by file permissions</p>
          <div className="wn-actions"><span className="wn-primary" data-done={on(s >= 3)}>{s >= 3 ? <><Check size={10} aria-hidden /> Fixed</> : "Fix permissions"}</span></div>
        </div>
        <p className="wn-fade wn-ok" data-on={on(s >= 4)}>alice@demo-server:~$</p>
      </div>
    </Window>
  );
}

/** Offline, then the network returns and the vault syncs by itself. */
function OnlineDemo() {
  const s = useLoop(4, 1400);
  return (
    <Window title="Notiq">
      <ul className="wn-list">
        <li><Wifi size={12} aria-hidden /> Network <em>{s === 0 ? "offline" : "connected"}</em></li>
        <li>{s === 2 ? <Loader2 size={12} className="wn-spin" aria-hidden /> : <Cloud size={12} aria-hidden />} Vault sync <em>{s < 2 ? "waiting" : s === 2 ? "syncing…" : "up to date"}</em></li>
      </ul>
      <p className="wn-statusbar">{s === 0 ? "No internet" : s < 3 ? "Back online" : "Synced just now"}</p>
    </Window>
  );
}

/** One press installs the helper, and the server's card turns on. */
function RootSetupDemo() {
  const s = useLoop(5, 1300);
  return (
    <div className="wn-center">
      <div className="wn-card wn-card--big" data-on="">
        <p className="wn-card-title"><ShieldCheck size={14} aria-hidden /> Approve root commands</p>
        <p className={s >= 3 ? "wn-ok" : "wn-dim"}>{s < 2 ? "Not set up on this server." : s === 2 ? "Installing…" : "On"}</p>
        <div className="wn-actions">
          <span className="wn-primary" data-pressed={on(s === 1)} data-done={on(s >= 3)}>
            {s === 2 ? <Loader2 size={12} className="wn-spin" aria-hidden /> : s >= 3 ? <><Check size={12} aria-hidden /> Installed</> : "Set up server"}
          </span>
        </div>
        <p className="wn-fade wn-dim" data-on={on(s >= 4)}>History (0) · Computers</p>
      </div>
    </div>
  );
}

/** A root request: the password is typed while the countdown runs. */
function RootApproveDemo() {
  const s = useLoop(5, 1300);
  return (
    <div className="wn-center">
      <div className="wn-card wn-card--big" data-on="">
        <p className="wn-card-title"><ShieldCheck size={14} aria-hidden /> Run as root?</p>
        <p>Install the nginx web server</p>
        <p className="wn-dim">Why: the demo app needs it · Undo: remove nginx</p>
        <p><code>› View command</code></p>
        <p className="wn-dim">Master password <span className="wn-typed" data-on={on(s >= 1)}>••••••••</span><span className="wn-caret" data-on={on(s < 3)} /></p>
        <div className="wn-actions">
          <span className="wn-dim">1:{59 - s * 7}</span>
          <span>Deny</span>
          <span className="wn-primary" data-pressed={on(s === 3)} data-done={on(s >= 4)}>
            {s >= 4 ? <><Check size={12} aria-hidden /> Approved</> : "Run as root"}
          </span>
        </div>
      </div>
    </div>
  );
}

/** An agent asks through notiq-run and gets the answer back. */
function RootAgentDemo() {
  const s = useLoop(5, 1400);
  return (
    <Window title="AI agent · demo-server">
      <div className="wn-term">
        <p><span className="wn-dim">&gt;</span> <span className="wn-typed" data-on={on(s >= 1)}>install nginx</span><span className="wn-caret" data-on={on(s < 2)} /></p>
        <p className="wn-fade" data-on={on(s >= 2)}>notiq-run --reason "What: …" -- apt-get install -y nginx</p>
        <p className="wn-fade wn-dim" data-on={on(s >= 2)}>{s < 3 ? "waiting for approval in Notiq…" : "approved"}</p>
        <p className="wn-fade wn-ok" data-on={on(s >= 4)}>nginx is installed.</p>
      </div>
    </Window>
  );
}

/** Quitting switches the access off; the name is there when it is switched on again. */
function AccessEndDemo() {
  const s = useLoop(4, 1600);
  return (
    <Window title="Notiq">
      <ul className="wn-list">
        <li><KeyRound size={12} aria-hidden /> ssh demo-server <em>{s === 0 || s === 3 ? "on" : "off"}</em></li>
        <li><Lock size={12} aria-hidden /> AI agent access <em>{s === 0 ? "on" : "off"}</em></li>
      </ul>
      <p className="wn-statusbar">{s === 0 ? "In use" : s === 1 ? "Notiq quit" : s === 2 ? "Started again: off" : "Switched on: same name"}</p>
    </Window>
  );
}

const flows: Partial<Record<DemoId, string[]>> = {
  safeSave: ["server.conf","Verify upload and original","Replace file"],
  fileVersions: ["File history · server.conf","Compare saved copy with draft","Restore and save"],
  resumeWork: ["Vault unlocked","2 files · 3 terminal panes","Restore workspace"],
  vaultShortcuts: ["Recent · Demo account","Pin login","Pinned · Copy username"],
  fileSearch: ["Search subfolders","configs / server.conf","Find and replace"],
};

function WorkflowDemo({steps}:{steps:string[]}) {
  const step=useLoop(3,1150);
  return <Window title={steps[0]}>
    <ul className="wn-list">{steps.map((label,i)=><li key={label} className="wn-fade" data-on={on(step>=i)}>
      <FileText size={13}/>{label}<em>{step>i ? "✓" : step===i ? "●" : ""}</em>
    </li>)}</ul>
  </Window>;
}

export function WhatsNewDemo({ id }: { id: DemoId }) {
  return (
    <div className="wn-stage" aria-hidden data-demo={id}>
      {flows[id] ? <WorkflowDemo steps={flows[id]!}/> : id === "remoteEditor" ? <RemoteEditorDemo /> : id === "rememberApproval" || id === "reconnectApproval" ? <ApprovalConnectionDemo reconnect={id === "reconnectApproval"} />
        : id === "rootsetup" ? <RootSetupDemo /> : id === "rootapprove" ? <RootApproveDemo /> : id === "rootagent" ? <RootAgentDemo /> : id === "accessend" ? <AccessEndDemo /> : id === "filetree" ? <FileTreeDemo /> : id === "filecopy" ? <FileCopyDemo /> : id === "refresh" ? <RefreshDemo /> : id === "regenkey" ? <RegenKeyDemo /> : id === "adminfile" ? <AdminFileDemo /> : id === "sshfix" ? <SshFixDemo /> : id === "online" ? <OnlineDemo /> : id === "dashboard" ? <DashboardDemo /> : id === "dualpane" ? <DualPaneDemo /> : id === "qrscan" ? <QrScanDemo /> : id === "switcher" ? <SwitcherDemo /> : id === "backlinks" ? <BacklinksDemo />
        : id === "providers" ? <ProvidersDemo /> : id === "autocomplete" ? <AutocompleteDemo /> : id === "tunnels" ? <TunnelsDemo /> : id === "terminal" ? <TerminalDemo /> : id === "approve" ? <ApproveDemo /> : id === "tunnel" ? <TunnelDemo />
        : id === "files" ? <FilesDemo /> : id === "editor" ? <EditorDemo /> : id === "vault" ? <VaultDemo />
        : id === "servers" ? <ServersDemo /> : id === "autofill" ? <AutofillDemo /> : id === "share" ? <ShareDemo /> : <UpdateDemo />}
    </div>
  );
}
