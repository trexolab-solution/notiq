import { useRef } from "react";
import { useDroppable } from "@dnd-kit/core";
import { CornerLeftUp, ChevronDown, ChevronUp, File, FileSymlink, Folder, FolderSymlink } from "lucide-react";
import { formatBytes } from "../../lib/vaultBackup";
import { formatModified, modeString, type RemoteEntry, type SortKey, type SortState } from "../../lib/sftp";
import { useEntryDnd, type EntryDrop } from "./useEntryDnd";
import { MARQUEE_CLASS, useMarquee, type MarqueeBox } from "./useMarquee";

export type { MarqueeBox };

const COLUMNS = "grid-cols-[28px_minmax(0,1fr)_88px_150px_88px]";

interface Props {
  entries: RemoteEntry[];
  /** The folder being listed (a dragged item dropped on a folder row here is moved into it). */
  dir: string;
  selected: ReadonlySet<string>;
  sort: SortState;
  onSort: (key: SortKey) => void;
  /** Click on a row: `mode` says whether Ctrl/Cmd (toggle) or Shift (range) was held. */
  onSelect: (name: string, mode: "single" | "toggle" | "range") => void;
  /** The header checkbox: select every item (`true`) or none. */
  onSelectAll?: (all: boolean) => void;
  onOpen: (entry: RemoteEntry) => void;
  /** Right-click on a row (`entry`) or on the empty space below the rows (`null`), at screen position x, y. */
  onMenu: (entry: RemoteEntry | null, x: number, y: number) => void;
  /** Click-and-drag on empty space: the names the band touches (`base` is the selection before the drag). */
  onMarquee: (names: string[], additive: boolean, base: ReadonlySet<string>) => void;
  /** The names being dragged right now (all selected items travel together): they all dim. */
  dragNames?: string[] | null;
  /** Items being deleted (shown fading out) and items that just arrived or were copied (a short glow). */
  pending?: ReadonlySet<string>;
  flash?: ReadonlySet<string>;
  /** The folder above this one (null at the top): shown as a ".." row that items can be dropped on to move them up. */
  parent?: string | null;
  onUp?: () => void;
  /** The empty-state text (an empty folder, or nothing matches the filter). */
  empty: string;
}

function Header({ label, k, sort, onSort, right }: { label: string; k?: SortKey; sort: SortState; onSort: (k: SortKey) => void; right?: boolean }) {
  const active = k && sort.key === k;
  const content = (
    <span className={`inline-flex items-center gap-1 ${right ? "justify-end w-full" : ""}`}>
      {label}
      {active && (sort.desc ? <ChevronDown size={11} aria-hidden /> : <ChevronUp size={11} aria-hidden />)}
    </span>
  );
  if (!k) return <div className={`px-2 ${right ? "text-right" : ""}`}>{content}</div>;
  return (
    <button type="button" onClick={() => onSort(k)} aria-sort={active ? (sort.desc ? "descending" : "ascending") : "none"}
            className={`px-2 text-left text-[11px] font-medium uppercase tracking-wide cursor-pointer hover:text-[var(--color-text)] ${active ? "text-[var(--color-text)]" : ""} ${right ? "text-right" : ""}`}>
      {content}
    </button>
  );
}

/** The ".." row: double-click goes up one folder, and items dropped on it move there (Ctrl or Alt held: copy). */
function UpRow({ parent, onUp }: { parent: string; onUp?: () => void }) {
  const drop = useDroppable({ id: `up:${parent}`, data: { dest: parent } satisfies EntryDrop });
  return (
    <div ref={drop.setNodeRef} data-up-row="" onDoubleClick={onUp} title="Up one folder: drop items here to move them up"
         className={`flex items-center gap-2 h-8 px-2 text-sm cursor-default select-none text-[var(--color-text-muted)] ${drop.isOver
           ? "bg-[var(--color-primary)]/20 ring-1 ring-inset ring-[var(--color-primary)] text-[var(--color-text)]" : "hover:bg-[var(--color-bg-tertiary)]"}`}>
      <span className="w-[28px] grid place-items-center"><CornerLeftUp size={14} aria-hidden /></span>
      <span>..</span>
    </div>
  );
}

function Glyph({ e }: { e: RemoteEntry }) {
  if (e.kind === "dir") return e.link ? <FolderSymlink size={15} aria-hidden /> : <Folder size={15} aria-hidden />;
  return e.link ? <FileSymlink size={15} aria-hidden /> : <File size={15} aria-hidden />;
}

function Row({ e, dir, on, dim, gone, fresh, onSelect, onOpen, onMenu }: {
  e: RemoteEntry; dir: string; on: boolean; dim: boolean; gone: boolean; fresh: boolean; onSelect: Props["onSelect"]; onOpen: Props["onOpen"]; onMenu: Props["onMenu"];
}) {
  const dnd = useEntryDnd(e, dir);
  return (
    <div ref={dnd.setRef} role="row" aria-selected={on} aria-busy={gone || undefined} tabIndex={-1} data-name={e.name} {...dnd.listeners}
         onClick={(ev) => onSelect(e.name, ev.shiftKey ? "range" : ev.ctrlKey || ev.metaKey ? "toggle" : "single")}
         onDoubleClick={() => onOpen(e)}
         onContextMenu={(ev) => { ev.preventDefault(); ev.stopPropagation(); onMenu(e, ev.clientX, ev.clientY); }}
         className={`rf-cols grid ${COLUMNS} items-center h-8 text-sm cursor-default select-none ${gone ? "rf-pending" : fresh ? "rf-flash" : ""} ${dnd.dragging || dim ? "opacity-40" : ""} ${dnd.over
           ? "bg-[var(--color-primary)]/20 ring-1 ring-inset ring-[var(--color-primary)]"
           : on ? "bg-[var(--color-primary)]/15 text-[var(--color-text)]" : "hover:bg-[var(--color-bg-tertiary)]"}`}>
      <div role="gridcell" className="grid place-items-center">
        <input type="checkbox" checked={on} aria-label={`Select ${e.name}`} tabIndex={-1} className="cursor-pointer accent-[var(--color-primary)]"
               onPointerDown={(ev) => ev.stopPropagation()} onClick={(ev) => { ev.stopPropagation(); onSelect(e.name, "toggle"); }} onChange={() => {}} />
      </div>
      <div role="gridcell" className="flex items-center gap-2 px-2 min-w-0">
        <span className={e.kind === "dir" ? "text-[var(--color-primary)]" : "text-[var(--color-text-muted)]"}><Glyph e={e} /></span>
        <span className="rf-name truncate">{e.name}</span>
      </div>
      <div role="gridcell" className="px-2 text-right text-xs tabular-nums text-[var(--color-text-muted)]">
        {e.kind === "dir" ? "" : formatBytes(e.size)}
      </div>
      <div role="gridcell" className="px-2 text-xs text-[var(--color-text-muted)] truncate">{formatModified(e.mtime)}</div>
      <div role="gridcell" className="px-2 text-right text-[11px] font-mono text-[var(--color-text-muted)] truncate">
        {modeString(e.mode)}
      </div>
    </div>
  );
}

/** The folder's listing: name, size, modified, permissions; click selects, double-click opens, drag moves. */
export function RemoteFileTable({ entries, dir, selected, sort, onSort, onSelect, onSelectAll, onOpen, onMenu, onMarquee, dragNames, pending, flash, parent, onUp, empty }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const band = useRef<HTMLDivElement>(null);
  useMarquee(scroller, band, () => selectedRef.current, onMarquee);
  return (
    <div role="grid" aria-label="Remote files" aria-multiselectable className="flex flex-col min-h-0 flex-1">
      <div role="row" className={`rf-cols rf-head grid ${COLUMNS} items-center h-7 shrink-0 text-[11px] font-medium uppercase tracking-wide text-[var(--color-text-muted)] border-b border-[var(--color-border)]`}>
        <div role="columnheader" className="grid place-items-center">
          <input type="checkbox" aria-label="Select all" tabIndex={-1} className="cursor-pointer accent-[var(--color-primary)]"
                 checked={entries.length > 0 && entries.every((e) => selected.has(e.name))}
                 ref={(el) => { if (el) el.indeterminate = selected.size > 0 && !entries.every((e) => selected.has(e.name)); }}
                 onChange={(ev) => onSelectAll?.(ev.target.checked)} />
        </div>
        <Header label="Name" k="name" sort={sort} onSort={onSort} />
        <Header label="Size" k="size" sort={sort} onSort={onSort} right />
        <Header label="Modified" k="mtime" sort={sort} onSort={onSort} />
        <Header label="Access" sort={sort} onSort={onSort} right />
      </div>
      <div ref={scroller} className="rf-scroll relative flex-1 min-h-0 overflow-y-auto" data-remote-rows="" onContextMenu={(ev) => { ev.preventDefault(); onMenu(null, ev.clientX, ev.clientY); }}>
        {parent && <UpRow parent={parent} onUp={onUp} />}
        {entries.length === 0 && <p className="px-3 py-8 text-center text-sm text-[var(--color-text-muted)]">{empty}</p>}
        {entries.map((e) => <Row key={e.name} e={e} dir={dir} on={selected.has(e.name)} dim={!!dragNames?.includes(e.name)} gone={!!pending?.has(e.name)} fresh={!!flash?.has(e.name)} onSelect={onSelect} onOpen={onOpen} onMenu={onMenu} />)}
        <div ref={band} aria-hidden className={MARQUEE_CLASS} style={{ display: "none" }} />
      </div>
    </div>
  );
}
