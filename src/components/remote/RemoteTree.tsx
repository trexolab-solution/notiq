import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Folder, FolderOpen, Loader2 } from "lucide-react";
import { useDroppable } from "@dnd-kit/core";
import { joinRemote, sftpList } from "../../lib/sftp";
import type { EntryDrop } from "./useEntryDnd";

/** `/a/b` → `["/", "/a", "/a/b"]`: the folders from the root down to `path`. */
export function ancestors(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  return ["/", ...parts.map((_, i) => `/${parts.slice(0, i + 1).join("/")}`)];
}

/** The names of the sub-folders to list under `path`: what was loaded, plus the next folder on the way to `current`. */
export function childNames(path: string, loaded: readonly string[] | undefined, current: string): string[] {
  const names = new Set(loaded ?? []);
  const chain = ancestors(current), at = chain.indexOf(path);
  if (at >= 0 && at < chain.length - 1) names.add(chain[at + 1].split("/").pop()!);
  return [...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}

function Node({ path, name, depth, current, open, loading, kids, onToggle, onGo }: {
  path: string; name: string; depth: number; current: string; open: ReadonlySet<string>; loading: ReadonlySet<string>;
  kids: Record<string, string[]>; onToggle: (p: string) => void; onGo: (p: string) => void;
}) {
  const drop = useDroppable({ id: `tree:${path}`, data: { dest: path } satisfies EntryDrop });
  const isOpen = open.has(path), isHere = path === current;
  const children = isOpen ? childNames(path, kids[path], current) : [];
  return (
    <>
      <div ref={drop.setNodeRef} role="treeitem" aria-expanded={isOpen} aria-selected={isHere} data-tree-path={path}
           className={`flex items-center h-7 pr-2 text-sm cursor-default select-none ${drop.isOver ? "bg-[var(--color-primary)]/20 ring-1 ring-inset ring-[var(--color-primary)]"
             : isHere ? "bg-[var(--color-primary)]/15 text-[var(--color-text)]" : "hover:bg-[var(--color-bg-tertiary)]"}`}
           style={{ paddingLeft: 4 + depth * 12 }} onClick={() => onGo(path)}>
        <button type="button" aria-label={isOpen ? `Collapse ${name}` : `Expand ${name}`} tabIndex={-1}
                onClick={(e) => { e.stopPropagation(); onToggle(path); }}
                className="grid place-items-center w-5 h-5 shrink-0 rounded hover:bg-[var(--color-bg-tertiary)] text-[var(--color-text-muted)]">
          {loading.has(path) ? <Loader2 size={11} className="animate-spin" aria-hidden /> : <ChevronRight size={12} aria-hidden className={isOpen ? "rotate-90" : ""} />}
        </button>
        <span className="mr-1.5 shrink-0 text-[var(--color-primary)]">{isOpen ? <FolderOpen size={14} aria-hidden /> : <Folder size={14} aria-hidden />}</span>
        <span className="truncate">{name}</span>
      </div>
      {children.map((c) => (
        <Node key={c} path={joinRemote(path, c)} name={c} depth={depth + 1} current={current} open={open} loading={loading} kids={kids} onToggle={onToggle} onGo={onGo} />
      ))}
    </>
  );
}

/**
 * The server's folders as a tree beside the list, like the explorer of a code editor: open or close a folder, click to
 * go there, and drop items on a folder to move them (Ctrl or Alt held: copy). Sub-folders load when a folder is opened;
 * the open folder's own sub-folders come from the listing already on screen (`here`).
 */
export function RemoteTree({ session, current, here, showHidden, onNavigate }: {
  session: number; current: string; here: readonly string[]; showHidden: boolean; onNavigate: (path: string) => void;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(ancestors(current)));
  const [loading, setLoading] = useState<ReadonlySet<string>>(() => new Set());
  const [loaded, setLoaded] = useState<Record<string, string[]>>({});

  const load = (p: string) => {
    setLoading((s) => new Set(s).add(p));
    sftpList(session, p)
      .then((l) => setLoaded((k) => ({ ...k, [p]: l.entries.filter((e) => e.kind === "dir" && (showHidden || !e.name.startsWith("."))).map((e) => e.name) })))
      .catch(() => setLoaded((k) => ({ ...k, [p]: [] })))
      .finally(() => setLoading((s) => { const n = new Set(s); n.delete(p); return n; }));
  };

  // Going somewhere opens the way down to it (and loads each folder on that way once).
  useEffect(() => {
    const chain = ancestors(current);
    setOpen((o) => new Set([...o, ...chain]));
    for (const p of chain) if (p !== current && !(p in loaded) && !loading.has(p)) load(p);
  }, [current, session]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setLoaded({}); }, [session, showHidden]);

  const kids = useMemo(() => ({ ...loaded, [current]: [...here] }), [loaded, current, here]);
  const toggle = (p: string) => {
    const wasOpen = open.has(p);
    setOpen((o) => { const n = new Set(o); if (wasOpen) n.delete(p); else n.add(p); return n; });
    if (!wasOpen && !(p in loaded) && p !== current) load(p);
  };

  return (
    <nav role="tree" aria-label="Folders on the server" data-testid="remote-tree"
         className="rf-scroll w-[210px] shrink-0 min-h-0 overflow-auto border-r border-[var(--color-border)] py-1">
      <Node path="/" name="/" depth={0} current={current} open={open} loading={loading} kids={kids} onToggle={toggle} onGo={onNavigate} />
    </nav>
  );
}
