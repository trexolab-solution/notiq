import { useEffect, useState } from "react";
import { AlertCircle, ArrowDownToLine, ArrowUpFromLine, Archive, Check, ChevronDown, ChevronUp, X } from "lucide-react";
import { formatBytes } from "../../lib/vaultBackup";
import { percent } from "../../lib/sftp";

import { Tooltip } from "../ui/Tooltip";
export interface Transfer {
  id: number;
  /** Upload, download, or an archive job on the server (compress / extract; no byte progress). */
  kind: "up" | "down" | "zip" | "unzip";
  name: string;
  done: number;
  total: number;
  state: "running" | "done" | "error" | "cancelled" | "skipped";
  error?: string;
}

/** How long a card of only successful transfers stays before it closes itself. */
const AUTO_CLOSE_MS = 8000;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Present participle, past tense and noun of each kind of job. */
const WORDS: Record<Transfer["kind"], { ing: string; past: string; noun: string }> = {
  up: { ing: "Uploading", past: "Uploaded", noun: "upload" },
  down: { ing: "Downloading", past: "Downloaded", noun: "download" },
  zip: { ing: "Compressing", past: "Compressed", noun: "compression" },
  unzip: { ing: "Extracting", past: "Extracted", noun: "extraction" },
};
/** The one kind all of `items` share, or null when they are mixed. */
const sameKind = (items: Transfer[]) => (items.length && items.every((t) => t.kind === items[0].kind) ? items[0].kind : null);

/** The card's headline: what is going on now, or how it all ended. */
export function summarize(items: Transfer[]): { text: string; busy: boolean; failed: number } {
  const running = items.filter((t) => t.state === "running");
  const failed = items.filter((t) => t.state === "error").length;
  if (running.length) {
    const kind = sameKind(running);
    const verb = kind ? WORDS[kind].ing : running.every((t) => t.kind === "up" || t.kind === "down") ? "Transferring" : "Working on";
    return { text: `${verb} ${plural(running.length, "item")}`, busy: true, failed };
  }
  const done = items.filter((t) => t.state === "done");
  if (failed) return { text: `${plural(failed, "transfer")} failed`, busy: false, failed };
  if (done.length) {
    const kind = sameKind(done);
    const what = kind ? WORDS[kind].noun : done.every((t) => t.kind === "up" || t.kind === "down") ? "transfer" : "job";
    return { text: `${plural(done.length, what)} complete`, busy: false, failed };
  }
  return { text: "Nothing was transferred", busy: false, failed };
}

/** What a row says under the name. */
function detail(t: Transfer): string {
  const verb = WORDS[t.kind].ing;
  switch (t.state) {
    case "running": return t.total > 0 ? `${verb} · ${percent(t.done, t.total)}% · ${formatBytes(t.done)} of ${formatBytes(t.total)}` : `${verb}…`;
    case "done": return WORDS[t.kind].past;
    case "error": return t.error || "Failed";
    case "cancelled": return "Cancelled";
    case "skipped": return "Skipped (kept the existing file)";
  }
}

/** A small circle that fills as the transfer runs; the cancel button sits in its middle on hover. */
function Ring({ pct, onCancel, label }: { pct: number; onCancel: () => void; label: string }) {
  const r = 11, c = 2 * Math.PI * r;
  return (
    <Tooltip content="Cancel"><button type="button" onClick={onCancel} aria-label={label}
            className="group relative grid place-items-center w-7 h-7 shrink-0 cursor-pointer rounded-full text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
      <svg width="28" height="28" viewBox="0 0 28 28" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="14" cy="14" r={r} fill="none" strokeWidth="2.5" className="stroke-[var(--color-bg-tertiary)]" />
        <circle cx="14" cy="14" r={r} fill="none" strokeWidth="2.5" strokeLinecap="round" className="stroke-[var(--color-primary)] transition-[stroke-dashoffset] duration-150"
                strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} />
      </svg>
      <X size={12} aria-hidden className="opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity" />
    </button></Tooltip>
  );
}

/**
 * Uploads and downloads as a floating card in the corner, like Google Drive's: a headline ("Uploading 2 items",
 * "3 uploads complete"), one row per file with a progress ring, collapse, and close once nothing is running. A card of
 * only successful transfers closes by itself after a few seconds.
 */
export function RemoteTransfers({ items, onCancel, onClear, reveal }: { reveal?:number; items: Transfer[]; onCancel: (id: number) => void; onClear: () => void }) {
  const [collapsed, setCollapsed] = useState(false);
  const [hover, setHover] = useState(false);
  const { text, busy, failed } = summarize(items);
  const allGood = !busy && failed === 0 && items.length > 0;

  const [hidden,hide]=useState(false);
  const [pinned,pin]=useState(false);
  useEffect(()=>{ if(reveal){ hide(false); pin(true); setCollapsed(false); } },[reveal]);
  useEffect(()=>{
    if (busy) {hide(false); setCollapsed(false); return;}
    if (!allGood || hover || pinned) return;
    const t=setTimeout(()=>hide(true),AUTO_CLOSE_MS);
    return ()=>clearTimeout(t);
  },[busy,allGood,hover,pinned,items]);

  if (hidden || items.length === 0) return null;

  const running = items.filter((t) => t.state === "running");
  const overall = running.length ? Math.round(percent(running.reduce((n,t)=>n+t.done,0),running.reduce((n,t)=>n+t.total,0))) : 100;

  return (
    <div className="absolute bottom-9 right-[var(--rf-gutter)] z-20 w-80 max-w-[calc(100%-var(--rf-gutter)*2)] rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] shadow-xl overflow-hidden"
         role="region" aria-label="Transfers" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div className="flex items-center gap-2 pl-3 pr-1 h-10 bg-[var(--color-bg-tertiary)]">
        <span className="flex-1 min-w-0 truncate text-sm font-medium" role="status">{text}</span>
        {busy && (
          <button type="button" onClick={() => running.forEach((t) => onCancel(t.id))}
                  className="text-xs px-2 h-6 rounded cursor-pointer text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-bg)]">
            Cancel all
          </button>
        )}
        <button type="button" aria-label={collapsed ? "Show transfers" : "Hide transfers"} aria-expanded={!collapsed} onClick={() => setCollapsed((v) => !v)}
                className="grid place-items-center w-7 h-7 rounded cursor-pointer text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-bg)]">
          {collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
        {!busy && (
          <button type="button" aria-label="Close" onClick={()=>{hide(true);pin(false);}}
                  className="grid place-items-center w-7 h-7 rounded cursor-pointer text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-bg)]">
            <X size={15} />
          </button>
        )}
      </div>
      {busy && (
        <div className="h-0.5 bg-[var(--color-bg-tertiary)]" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={overall} aria-label="Overall progress">
          <div className="h-full bg-[var(--color-primary)] transition-[width] duration-150" style={{ width: `${overall}%` }} />
        </div>
      )}
      {!collapsed && <div className="flex items-center justify-between px-3 py-2 text-xs text-[var(--color-text-muted)]">
        <span>{items.filter(t=>t.state==="done").length} complete · {failed} failed</span>
        <button type="button" className="text-[var(--color-primary)]" disabled={running.length===items.length} onClick={()=>{pin(false);onClear();}}>Clear finished</button>
      </div>}
      {!collapsed && (
        <ul className="max-h-56 overflow-y-auto py-1">
          {items.map((t) => (
            <li key={t.id} className="flex items-center gap-2.5 px-3 h-12">
              <span className="text-[var(--color-text-muted)] shrink-0" aria-hidden>
                {t.kind === "up" ? <ArrowUpFromLine size={15} /> : t.kind === "down" ? <ArrowDownToLine size={15} /> : <Archive size={15} />}
              </span>
              <div className="flex-1 min-w-0">
                <p className="truncate text-sm">{t.name}</p>
                <p className={`truncate text-[11px] ${t.state === "error" ? "text-[var(--color-danger)]" : "text-[var(--color-text-muted)]"}`}>{detail(t)}</p>
              </div>
              {t.state === "running" && <Ring pct={percent(t.done, t.total)} label={`Cancel ${t.name}`} onCancel={() => onCancel(t.id)} />}
              {t.state === "done" && <Check size={16} className="shrink-0 text-[var(--color-success)]" aria-label="Done" />}
              {t.state === "error" && <AlertCircle size={16} className="shrink-0 text-[var(--color-danger)]" aria-label="Failed" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
