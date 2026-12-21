import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftToLine, ArrowRightToLine, ArrowUp, File, Folder, HardDrive, House, RefreshCw, RefreshCcwDot } from "lucide-react";
import { RowIconButton } from "../vault/ListEditor";
import { formatBytes } from "../../lib/vaultBackup";
import { formatModified, type SortState } from "../../lib/sftp";
import { joinLocal, localHome, localList, localRoots, localTransfer, type LocalEntry } from "../../lib/localFiles";
import { toast } from "../../lib/toast";
import { RemoteListSkeleton, useDelayed } from "./RemoteSkeleton";

const KEY = "pref:filesLocalDir";
const readDir = () => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } };
const saveDir = (d: string) => { try { localStorage.setItem(KEY, d); } catch { /* storage unavailable */ } };

function sorted(list: LocalEntry[], sort: SortState): LocalEntry[] {
  const v = (e: LocalEntry) => (sort.key === "size" ? e.size : sort.key === "mtime" ? e.mtime ?? 0 : 0);
  return [...list].sort((a, b) => {
    if ((a.kind === "dir") !== (b.kind === "dir")) return a.kind === "dir" ? -1 : 1;
    const d = sort.key === "name" ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : v(a) - v(b);
    return sort.desc ? -d : d;
  });
}

/**
 * This computer's side of the two-pane file manager: browse a folder here, then upload what is selected (button, or
 * drag it onto the server's list or one of its folders), download the server's selection into this folder, or sync
 * this folder to the server's open one. `refreshKey` reloads the listing (after a download into it).
 */
export function LocalPane({ showHidden, sort, onUpload, onDropUpload, onDownloadHere, canDownload, onSync, refreshKey }: {
  showHidden: boolean;
  sort: SortState;
  onUpload: (paths: string[]) => void;
  /** Dropped on the server's side: `folder` is the server folder row it was dropped on, if any. */
  onDropUpload: (paths: string[], folder: string | null) => void;
  onDownloadHere: (dir: string) => void;
  canDownload: boolean;
  onSync: (dir: string) => void;
  refreshKey: number;
}) {
  const [dir, setDir] = useState(readDir);
  const [typed, setTyped] = useState<string | null>(null);
  const [entries, setEntries] = useState<LocalEntry[]>([]);
  const [parent, setParent] = useState<string | null>(null);
  const [roots, setRoots] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [ghost, setGhost] = useState<{ x: number; y: number; n: number; verb: string } | null>(null);
  const cursor = useRef<string | null>(null);
  const anchor = useRef<string | null>(null);
  const seq = useRef(0);
  const skeleton = useDelayed(loading);

  const load = useCallback(async (want: string) => {
    const mine = ++seq.current;
    setLoading(true); setError("");
    try {
      const l = await localList(want);
      if (mine !== seq.current) return;
      setDir(l.path); saveDir(l.path); setParent(l.parent); setEntries(l.entries); setPicked(new Set()); anchor.current = null;
    } catch (e) {
      if (mine !== seq.current) return;
      setError(typeof e === "string" ? e : "Couldn't open that folder.");
    } finally { if (mine === seq.current) setLoading(false); }
  }, []);
  useEffect(() => { void load(readDir()); localRoots().then(setRoots).catch(() => {}); }, [load]);
  useEffect(() => { if (refreshKey) void load(dir); }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => sorted(entries.filter((e) => e.kind !== "other" && (showHidden || !e.hidden)), sort), [entries, showHidden, sort]);
  const pickedPaths = shown.filter((e) => picked.has(e.name)).map((e) => joinLocal(dir, e.name));

  /** The folder row of this pane under a point (not one of the dragged items themselves). */
  const folderAt = (x: number, y: number, names: string[]): string | null => {
    const row = document.elementsFromPoint(x, y).map((n) => n.closest<HTMLElement>("[data-local-pane] [data-local-kind='dir']")).find(Boolean);
    return row?.dataset.localName && !names.includes(row.dataset.localName) ? row.dataset.localName : null;
  };
  const inPane = (x: number, y: number) => document.elementsFromPoint(x, y).some((n) => n.closest("[data-local-pane]"));
  /** Arrow keys, Home and End move the selection (with Shift they extend it); Ctrl+A selects all; Enter opens a folder. */
  const onKey = (e: React.KeyboardEvent) => {
    if (!shown.length) return;
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === "a") { e.preventDefault(); setPicked(new Set(shown.map((x) => x.name))); return; }
    if (k === "Enter" && picked.size === 1) {
      const one = shown.find((x) => picked.has(x.name));
      if (one?.kind === "dir") { e.preventDefault(); void load(joinLocal(dir, one.name)); }
      return;
    }
    if (k === "Backspace" && parent) { e.preventDefault(); void load(parent); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(k) || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const at = shown.findIndex((x) => x.name === (cursor.current ?? [...picked].pop()));
    const i = k === "Home" ? 0 : k === "End" ? shown.length - 1 : k === "ArrowDown" ? (at < 0 ? 0 : Math.min(at + 1, shown.length - 1)) : (at < 0 ? shown.length - 1 : Math.max(at - 1, 0));
    const name = shown[i].name;
    if (e.shiftKey && anchor.current) {
      const a = shown.findIndex((x) => x.name === anchor.current);
      setPicked(new Set(shown.slice(Math.min(a, i), Math.max(a, i) + 1).map((x) => x.name)));
    } else { anchor.current = name; setPicked(new Set([name])); }
    cursor.current = name;
    document.querySelector<HTMLElement>(`[data-local-pane] [data-local-name="${CSS.escape(name)}"]`)?.scrollIntoView({ block: "nearest" });
  };

  const select = (name: string, ev: React.MouseEvent) => {
    cursor.current = name;
    if (ev.shiftKey && anchor.current) {
      const a = shown.findIndex((e) => e.name === anchor.current), b = shown.findIndex((e) => e.name === name);
      if (a >= 0 && b >= 0) { setPicked(new Set(shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((e) => e.name))); return; }
    }
    anchor.current = name;
    setPicked((prev) => {
      if (!(ev.ctrlKey || ev.metaKey)) return new Set([name]);
      const n = new Set(prev); if (n.has(name)) n.delete(name); else n.add(name); return n;
    });
  };

  // Dragging rows onto the server's side (pointer-based: the window's own file drop handles drags from outside).
  const startDrag = (e: React.PointerEvent, name: string) => {
    if (e.button !== 0) return;
    const names = picked.has(name) ? shown.filter((x) => picked.has(x.name)).map((x) => x.name) : [name];
    const x0 = e.clientX, y0 = e.clientY;
    let on = false;
    const move = (m: PointerEvent) => {
      if (!on && Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return;
      on = true;
      document.body.style.userSelect = "none";
      const into = inPane(m.clientX, m.clientY) ? folderAt(m.clientX, m.clientY, names) : null;
      setGhost({ x: m.clientX, y: m.clientY, n: names.length, verb: into ? (m.ctrlKey || m.altKey ? "Copy" : "Move") : "Upload" });
    };
    const up = (u: PointerEvent) => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      document.body.style.userSelect = "";
      setGhost(null);
      if (!on) return;
      // Dropped on a folder of this same pane: moved into it (Ctrl or Alt held: copied).
      const into = inPane(u.clientX, u.clientY) ? folderAt(u.clientX, u.clientY, names) : null;
      if (into) {
        localTransfer(names.map((n) => joinLocal(dir, n)), joinLocal(dir, into), u.ctrlKey || u.altKey)
          .catch((e) => toast.error(typeof e === "string" ? e : "Couldn't do that."))
          .finally(() => void load(dir));
        return;
      }
      const at = document.elementFromPoint(u.clientX, u.clientY);
      if (!at?.closest("[data-remote-side]")) return;
      const row = at.closest<HTMLElement>("[data-remote-side] [data-name]");
      onDropUpload(names.map((n) => joinLocal(dir, n)), row?.dataset.name ?? null);
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };

  return (
    <section aria-label="This PC" data-local-pane="" data-local-dir={dir} className="flex flex-col min-h-0 min-w-0 h-full">
      <div className="flex items-center gap-0.5 h-10 px-2 border-b border-[var(--color-border)] shrink-0">
        <RowIconButton label="Up one folder" icon={<ArrowUp size={15} />} disabled={!parent} onClick={() => parent && void load(parent)} />
        <RowIconButton label="Home folder" icon={<House size={15} />} onClick={() => void localHome().then(load)} />
        {roots.length > 1 && (
          <label className="relative" title="Drives">
            <span className="sr-only">Drive</span>
            <HardDrive size={14} className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" aria-hidden />
            <select aria-label="Drive" value="" onChange={(e) => e.target.value && void load(e.target.value)}
                    className="h-7 w-[3.25rem] cursor-pointer appearance-none rounded-md bg-transparent pl-6 text-xs text-transparent hover:bg-[var(--color-bg-tertiary)]">
              <option value="" />
              {roots.map((r) => <option key={r} value={r} className="text-[var(--color-text)]">{r}</option>)}
            </select>
          </label>
        )}
        <input aria-label="Folder on this PC" spellCheck={false} value={typed ?? dir} onFocus={() => setTyped(dir)} onBlur={() => setTyped(null)}
               onChange={(e) => setTyped(e.target.value)}
               onKeyDown={(e) => { if (e.key === "Enter" && typed) { void load(typed.trim()); (e.target as HTMLInputElement).blur(); } else if (e.key === "Escape") (e.target as HTMLInputElement).blur(); }}
               className="h-7 min-w-0 flex-1 rounded-md border border-transparent bg-[var(--color-bg-secondary)] px-2 font-mono text-xs text-[var(--color-text)] focus:border-[var(--color-primary)] focus:outline-none" />
        <RowIconButton label="Refresh" icon={<RefreshCw size={14} className={loading ? "animate-spin" : ""} />} onClick={() => void load(dir)} />
      </div>
      <div className="flex items-center gap-1 h-9 px-2 border-b border-[var(--color-border)] shrink-0 text-xs">
        <RowIconButton label="Upload the selected items to the server's open folder" tooltip="Upload to the server" icon={<ArrowRightToLine size={15} />}
                       disabled={!pickedPaths.length} onClick={() => onUpload(pickedPaths)} />
        <RowIconButton label="Download the server's selected items into this folder" tooltip="Download the server's selection here" icon={<ArrowLeftToLine size={15} />}
                       disabled={!canDownload} onClick={() => onDownloadHere(dir)} />
        <RowIconButton label="Sync this folder to the server's open folder" tooltip="Sync to server: upload what is new or changed here (nothing is deleted)" icon={<RefreshCcwDot size={15} />}
                       disabled={!dir} onClick={() => onSync(dir)} />
        <span className="ml-auto truncate text-[var(--color-text-muted)]">{picked.size ? `${picked.size} selected` : `${shown.length} items`}</span>
      </div>
      <div role="grid" aria-label="Files on this PC" aria-multiselectable tabIndex={0} onKeyDown={onKey} className="rf-scroll relative flex-1 min-h-0 overflow-y-auto outline-none"
           onClick={(e) => { if (e.target === e.currentTarget) setPicked(new Set()); }}>
        {error ? <p className="px-3 py-8 text-center text-sm text-[var(--color-danger)]" role="alert">{error}</p>
          : skeleton ? <RemoteListSkeleton view="list" rows={8} />
          : shown.length === 0 ? <p className="px-3 py-8 text-center text-sm text-[var(--color-text-muted)]">This folder is empty.</p>
          : shown.map((e) => {
            const on = picked.has(e.name);
            return (
              <div key={e.name} role="row" aria-selected={on} data-local-name={e.name} data-local-kind={e.kind} tabIndex={-1}
                   onPointerDown={(ev) => startDrag(ev, e.name)} onClick={(ev) => select(e.name, ev)}
                   onDoubleClick={() => { if (e.kind === "dir") void load(joinLocal(dir, e.name)); else onUpload([joinLocal(dir, e.name)]); }}
                   title={e.kind === "dir" ? "Double-click to open" : "Double-click to upload to the server"}
                   className={`grid grid-cols-[minmax(0,1fr)_72px_120px] items-center h-8 px-2 text-sm cursor-default select-none ${on ? "bg-[var(--color-primary)]/15" : "hover:bg-[var(--color-bg-tertiary)]"}`}>
                <span className="flex items-center gap-2 min-w-0">
                  <span className={e.kind === "dir" ? "text-[var(--color-primary)]" : "text-[var(--color-text-muted)]"}>{e.kind === "dir" ? <Folder size={15} aria-hidden /> : <File size={15} aria-hidden />}</span>
                  <span className="truncate">{e.name}</span>
                </span>
                <span className="text-right text-xs tabular-nums text-[var(--color-text-muted)]">{e.kind === "dir" ? "" : formatBytes(e.size)}</span>
                <span className="pl-3 text-xs text-[var(--color-text-muted)] truncate">{formatModified(e.mtime)}</span>
              </div>
            );
          })}
      </div>
      {ghost && (
        <div aria-hidden className="pointer-events-none fixed z-50 rounded-md bg-[var(--color-primary)] px-2 py-1 text-xs font-medium text-[var(--color-on-primary,#fff)] shadow-lg"
             style={{ left: ghost.x + 12, top: ghost.y + 12 }}>
          {ghost.verb} {ghost.n === 1 ? "1 item" : `${ghost.n} items`}
        </div>
      )}
    </section>
  );
}
