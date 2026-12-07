import { useEffect, useMemo, useRef, useState } from "react";
import { CornerDownLeft, Pencil, Play, Search, Server, Settings2, X } from "lucide-react";
import { Button } from "../ui/Button";
import { SnippetListEditor } from "./SnippetListEditor";
import { vaultReadFile, vaultErrorMessage } from "../../lib/vault";
import { parseSecret } from "../../lib/secretEntry";
import { readFileEntry } from "../../lib/fileOps";
import { setEntrySection } from "../../lib/entryUi";
import { useAppStore } from "../../store";
import { toast } from "../../lib/toast";
import {
  SNIPPETS_EVENT, filterSnippets, parseSnippets, readGlobalSnippets, snippetLabel, writeGlobalSnippets, type Snippet,
} from "../../lib/snippets";

interface Row { s: Snippet; scope: "server" | "global" }

/**
 * The terminal's Snippets menu: the active pane's server snippets (from its SSH entry) and the snippets for every
 * server, with a search. Click or Enter runs one; the insert button (or Shift+Enter) only types it at the prompt.
 * The snippets for every server are edited right here; a server's own are edited in its entry (Snippets section).
 */
export function SnippetsMenu({ server, onSend, onClose }: {
  server?: { path: string; title: string };
  onSend: (command: string, run: boolean) => void;
  onClose: () => void;
}) {
  const [own, setOwn] = useState<Snippet[]>([]);
  const [global, setGlobal] = useState<Snippet[]>(readGlobalSnippets);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(false);
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!server) { setOwn([]); return; }
    let alive = true;
    vaultReadFile(server.path)
      .then((f) => { if (alive) setOwn(parseSnippets(parseSecret("ssh", f.content).fields.snippets)); })
      .catch(() => { if (alive) setOwn([]); });
    return () => { alive = false; };
  }, [server]);
  useEffect(() => {
    const sync = () => setGlobal(readGlobalSnippets());
    window.addEventListener(SNIPPETS_EVENT, sync);
    return () => window.removeEventListener(SNIPPETS_EVENT, sync);
  }, []);
  // Closes on a click outside or Escape.
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Element;
      if (box.current && !box.current.contains(t) && !t.closest?.("[data-snippets-toggle]")) onClose(); // the toggle button closes it itself
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); if (editing) setEditing(false); else onClose(); } };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("pointerdown", down, true); window.removeEventListener("keydown", key, true); };
  }, [onClose, editing]);
  useEffect(() => { if (!editing) search.current?.focus(); }, [editing]);

  const rows: Row[] = useMemo(() => [
    ...filterSnippets(own, query).map((s) => ({ s, scope: "server" as const })),
    ...filterSnippets(global, query).map((s) => ({ s, scope: "global" as const })),
  ], [own, global, query]);
  useEffect(() => { setAt(0); }, [query]);

  const send = (s: Snippet, run: boolean) => { onSend(s.command, run); onClose(); };
  const editServer = async () => {
    if (!server) return;
    try {
      setEntrySection("", server.path, "snippets");
      useAppStore.getState().openVaultEntry(await readFileEntry(server.path), "permanent");
      onClose();
    } catch (e) { toast.error(vaultErrorMessage(e)); }
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(rows.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter" && rows[at]) { e.preventDefault(); send(rows[at].s, !e.shiftKey); }
  };

  return (
    <div ref={box} role="dialog" aria-label="Snippets" data-snippets-menu=""
         className="absolute right-2 top-9 z-30 flex max-h-[min(28rem,70vh)] w-[min(26rem,calc(100%-1rem))] flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] text-[var(--color-text)] shadow-[0_8px_30px_rgb(0_0_0/0.25)]">
      {editing ? (
        <>
          <div className="flex items-center gap-2 border-b border-[var(--color-border)] px-3 py-2">
            <span className="flex-1 text-[13px] font-semibold">Snippets for every server</span>
            <Button size="sm" variant="ghost" className="!p-0 h-7 w-7 justify-center" aria-label="Done" icon={<X size={13} />} onClick={() => setEditing(false)} />
          </div>
          <div className="flex-1 overflow-y-auto p-3">
            <p className="mb-2 text-xs text-[var(--color-text-muted)]">Kept on this computer, not in the vault: don't put passwords here. Commands for one server go in its entry.</p>
            <SnippetListEditor value={global} onChange={(next) => writeGlobalSnippets(next)} />
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center gap-2 border-b border-[var(--color-border)] px-3">
            <Search size={13} className="shrink-0 text-[var(--color-text-muted)]" aria-hidden />
            <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey} placeholder="Search snippets"
                   aria-label="Search snippets" spellCheck={false}
                   className="h-10 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[var(--color-text-muted)]" />
          </div>
          <ul role="listbox" aria-label="Snippets" className="flex-1 overflow-y-auto p-1">
            {rows.map((r, i) => {
              const first = i === 0 || rows[i - 1].scope !== r.scope;
              return (
                <li key={`${r.scope}-${r.s.id}`} role="none">
                  {first && (
                    <div className="px-2 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
                      {r.scope === "server" ? server?.title || "This server" : "Every server"}
                    </div>
                  )}
                  <div role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)}
                       className={`group flex items-center gap-2 rounded-md px-2 py-1.5 ${i === at ? "bg-[var(--color-bg-tertiary)]" : ""}`}>
                    <button type="button" className="flex min-w-0 flex-1 cursor-pointer flex-col text-left" onClick={() => send(r.s, true)}
                            title="Run (Enter)">
                      <span className="truncate text-[13px] font-medium">{snippetLabel(r.s)}</span>
                      {r.s.name.trim() && <span className="truncate font-mono text-[11.5px] text-[var(--color-text-muted)]">{r.s.command.split("\n")[0]}</span>}
                    </button>
                    <button type="button" aria-label={`Type “${snippetLabel(r.s)}” without running it`} title="Type without running (Shift+Enter)"
                            onClick={() => send(r.s, false)}
                            className="shrink-0 cursor-pointer rounded p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-secondary)] hover:text-[var(--color-text)]">
                      <CornerDownLeft size={13} aria-hidden />
                    </button>
                    <button type="button" aria-label={`Run “${snippetLabel(r.s)}”`} title="Run (Enter)" onClick={() => send(r.s, true)}
                            className="shrink-0 cursor-pointer rounded p-1 text-[var(--color-primary)] hover:bg-[var(--color-bg-secondary)]">
                      <Play size={13} aria-hidden />
                    </button>
                  </div>
                </li>
              );
            })}
            {rows.length === 0 && (
              <li className="px-3 py-6 text-center text-xs text-[var(--color-text-muted)]">
                {query.trim() ? `No snippets match “${query.trim().slice(0, 40)}”.` : "No snippets yet. Save commands you run often and run them from here."}
              </li>
            )}
          </ul>
          <div className="flex flex-wrap items-center gap-1 border-t border-[var(--color-border)] px-2 py-1.5">
            <Button size="sm" variant="ghost" icon={<Settings2 size={12} />} onClick={() => setEditing(true)}>Every server's snippets</Button>
            {server && <Button size="sm" variant="ghost" icon={<Server size={12} />} onClick={() => void editServer()}>
              <span className="inline-flex items-center gap-1">This server's <Pencil size={10} aria-hidden /></span></Button>}
          </div>
        </>
      )}
    </div>
  );
}
