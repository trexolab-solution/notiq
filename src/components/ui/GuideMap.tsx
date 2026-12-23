import { useLayoutEffect, useRef, useState } from "react";
import {
  Archive, ArrowLeftRight, Check, Cloud, Download, FolderOpen, Globe, Lock, MapPin, MousePointer2, PenTool, Play, Puzzle, RotateCw,
  Settings, ShieldCheck, SquareTerminal, Wifi,
} from "lucide-react";
import type { GuideView } from "../../config/guide";

/**
 * The small picture of the app in the Guide. Each view is a wireframe with made-up content; the spot a step talks
 * about is lit with a ring and a pointer glides to it. Decoration only (the step's text says it all), so it is hidden
 * from screen readers. With "reduce motion" the pointer jumps and nothing pulses.
 */

type Spot = (id: string, cls?: string) => { "data-spot": string; "data-hot"?: string; className: string };

/** `caption` names what the ring is on ("Cloud button"), shown on the picture so the eye has something to read. */
export function GuideMap({ view, spot, sample, caption }: { view: GuideView; spot: string; sample?: string; caption?: string }) {
  const map = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);

  // The pointer goes to the middle of the lit spot (measured, so it follows the picture at any width).
  useLayoutEffect(() => {
    const root = map.current;
    const el = root?.querySelector<HTMLElement>(`[data-spot="${spot}"]`);
    if (!root || !el) { setAt(null); return; }
    const a = root.getBoundingClientRect(), b = el.getBoundingClientRect();
    setAt({ x: b.left - a.left + Math.min(b.width * 0.62, b.width - 8), y: b.top - a.top + b.height * 0.62 });
  }, [view, spot]);

  const s: Spot = (id, cls = "") => ({ "data-spot": id, ...(id === spot ? { "data-hot": "" } : {}), className: `gd-s ${cls}`.trim() });

  return (
    <div className="gd-map" ref={map} aria-hidden data-view={view}>
      {view === "app" && <AppView s={s} />}
      {view === "entry" && <EntryView s={s} />}
      {view === "files" && <FilesView s={s} />}
      {view === "terminal" && <TerminalView s={s} sample={sample} />}
      {view === "phone" && <PhoneView s={s} />}
      {view === "browser" && <BrowserView s={s} />}
      {caption && <span className="gd-caption" key={`${view}-${spot}-cap`}><MapPin size={11} aria-hidden /> {caption}</span>}
      {sample && view !== "terminal" && view !== "entry" && <span className="gd-chip" key={`${view}-${spot}-${sample}`}>{sample}</span>}
      {at && <MousePointer2 className="gd-pointer" size={16} style={{ transform: `translate(${at.x}px, ${at.y}px)` }} />}
    </div>
  );
}

function AppView({ s }: { s: Spot }) {
  return (
    <div className="gd-app">
      <div className="gd-title">
        <span {...s("modes", "gd-modes")}><b>Source</b><b>Preview</b><b>Split</b></span>
        <span className="gd-grow" />
        <span {...s("sync", "gd-ico")}><Cloud size={12} /></span>
        <span {...s("update", "gd-ico")}><RotateCw size={12} /></span>
      </div>
      <div className="gd-body">
        <div className="gd-rail">
          <span {...s("rail-whiteboard", "gd-ico")}><PenTool size={12} /></span>
          <span {...s("rail-vault", "gd-ico")}><Lock size={12} /></span>
          <span {...s("rail-settings", "gd-ico")}><Settings size={12} /></span>
        </div>
        <div {...s("sidebar", "gd-side")}><i /><i /><i /><i /></div>
        <div className="gd-main">
          <div {...s("tabs", "gd-tabs")}><b>notes.md</b><b>todo.md</b><em>+</em></div>
          <div {...s("editor", "gd-editor")}><i /><i /><i /><i /></div>
          <div {...s("terminal", "gd-term")}>$ _</div>
        </div>
      </div>
      <div className="gd-status"><span {...s("share", "gd-pill")}><Wifi size={10} /> WebDAV</span></div>
    </div>
  );
}

function EntryView({ s }: { s: Spot }) {
  return (
    <div className="gd-entry">
      <div className="gd-form">
        <p className="gd-h">Demo server</p>
        <div {...s("fields", "gd-fields")}>
          <div><em>Host</em><span>demo.example.com</span></div>
          <div><em>User</em><span>alice</span></div>
        </div>
        <div {...s("monitor", "gd-bars")}><i style={{ height: "40%" }} /><i style={{ height: "70%" }} /><i style={{ height: "55%" }} /><i style={{ height: "85%" }} /><i style={{ height: "60%" }} /></div>
        <div className="gd-card">
          <span>Use from your own terminal</span>
          <span className="gd-card-actions">
            <span {...s("tunnel", "gd-ico")}><ArrowLeftRight size={12} /></span>
            <span {...s("power", "gd-ico gd-power")}><span /></span>
          </span>
        </div>
        <div {...s("open-line", "gd-open")}><Globe size={11} /> 127.0.0.1:8080 · Open</div>
        <div {...s("root", "gd-card")}><span>Approve root commands</span><span className="gd-btn">Set up server</span></div>
      </div>
      <div {...s("menu", "gd-menu")}><b><SquareTerminal size={11} /> Open in terminal</b><b><FolderOpen size={11} /> Open file manager</b></div>
      <div {...s("tunnel-dialog", "gd-dialog")}>
        <p>Open a port on this PC</p>
        <div><em>This PC</em><span>8080</span></div>
        <div><em>Server</em><span>3000</span></div>
        <span className="gd-btn">Save &amp; connect</span>
      </div>
    </div>
  );
}

function FilesView({ s }: { s: Spot }) {
  return (
    <div className="gd-files">
      <div {...s("path", "gd-path")}><span>/home/alice/site</span><span {...s("trash", "gd-ico")}><Archive size={12} /></span></div>
      <div {...s("toolbar", "gd-toolbar")}><i /><i /><i /><i /><i /></div>
      <div {...s("list", "gd-list")}>
        <div><FolderOpen size={11} /> assets <em>—</em></div>
        <div><i /> index.html <em>2 KB</em></div>
        <div><i /> notes.txt <em>1 KB</em></div>
      </div>
      <div {...s("status", "gd-status")}><span>3 items</span></div>
    </div>
  );
}

function TerminalView({ s, sample }: { s: Spot; sample?: string }) {
  return (
    <div className="gd-terminal">
      <div className="gd-tbar"><i /><i /><i /><span>PowerShell</span></div>
      <div className="gd-tbody">
        <p {...s("command", "gd-line")}><em>PS C:\Users\alice&gt;</em> <span className="gd-typed">{sample ?? "ssh demo-server"}</span></p>
        <p {...s("shell", "gd-line")}><span className="gd-ok">alice@demo-server:~$</span> ls</p>
      </div>
      <div {...s("allow", "gd-allow")}><ShieldCheck size={12} /> Allow this connection? <b>Started by PowerShell</b> <span className="gd-btn">Allow</span></div>
    </div>
  );
}

function PhoneView({ s }: { s: Spot }) {
  return (
    <div className="gd-phone">
      <div className="gd-frame">
        <div {...s("download", "gd-apk")}><Download size={12} /> Notiq-android.apk</div>
        <div {...s("signin", "gd-signin")}><span className="gd-btn">Sign in with Google</span><span className="gd-field">••••••••••</span></div>
        <div {...s("list", "gd-plist")}><div><i /> Demo bank</div><div><i /> Demo mail</div></div>
        <div {...s("codes", "gd-codes")}><span className="gd-ring"><Check size={9} /></span> 482 913</div>
      </div>
    </div>
  );
}

function BrowserView({ s }: { s: Spot }) {
  return (
    <div className="gd-browser">
      <div className="gd-bbar"><span className="gd-url">demo-bank.example</span><span {...s("extension", "gd-ico")}><Puzzle size={12} /></span></div>
      <div {...s("page", "gd-page")}><span className="gd-field">alice</span><span className="gd-field">••••••••</span><span className="gd-btn gd-btn--ghost"><Play size={9} /> Sign in</span></div>
      <div {...s("approve", "gd-allow gd-allow--float")}><ShieldCheck size={12} /> demo-bank.example asks <span className="gd-btn">Allow</span></div>
    </div>
  );
}
