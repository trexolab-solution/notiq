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

export function WhatsNewDemo({ id }: { id: DemoId }) {
  return (
    <div className="wn-stage" aria-hidden data-demo={id}>
      {id === "providers" ? <ProvidersDemo /> : id === "autocomplete" ? <AutocompleteDemo /> : id === "tunnels" ? <TunnelsDemo /> : id === "terminal" ? <TerminalDemo /> : id === "approve" ? <ApproveDemo /> : id === "tunnel" ? <TunnelDemo />
        : id === "files" ? <FilesDemo /> : id === "editor" ? <EditorDemo /> : id === "vault" ? <VaultDemo />
        : id === "servers" ? <ServersDemo /> : id === "autofill" ? <AutofillDemo /> : id === "share" ? <ShareDemo /> : <UpdateDemo />}
    </div>
  );
}
