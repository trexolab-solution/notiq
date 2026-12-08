import { useEffect, useMemo, useState } from "react";
import { ChevronRight, CornerDownRight, Lock } from "lucide-react";
import { useAppStore } from "../../store";
import { useVaultStore } from "../../store/vaultStore";
import { vaultList, vaultReadFile, VAULT_CHANGED_EVENT } from "../../lib/vault";
import { ensureVaultDir } from "../../lib/vaultDir";
import { toFull } from "../../lib/vaultTree";
import { openEntry } from "../vault/sidebar/actions";
import { findBacklinks, type LinkSource } from "../../lib/backlinks";
import type { Tab } from "../../types";

/** Most vault notes looked through, and the longest part of one that is read for links. */
const MAX_VAULT_NOTES = 500;
const MAX_NOTE_CHARS = 200_000;
const OPEN_KEY = "pref:backlinksOpen";

const noteName = (title: string) => title.replace(/\.md$/i, "");

interface VaultNote { rel: string; path: string; title: string; content: string }

/** The vault's Markdown notes while it is unlocked, read again when something in the vault changes. */
function useVaultNotes(): { notes: VaultNote[]; root: string } {
  const unlocked = useVaultStore((s) => s.unlocked);
  const [state, setState] = useState<{ notes: VaultNote[]; root: string }>({ notes: [], root: "" });
  useEffect(() => {
    if (!unlocked) { setState({ notes: [], root: "" }); return; }
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const root = (await ensureVaultDir()).replace(/\\/g, "/").replace(/\/+$/, "");
        const items = (await vaultList()).filter((i) => !i.dir && !i.trashed_at && i.ext === "md").slice(0, MAX_VAULT_NOTES);
        const notes: VaultNote[] = [];
        for (const it of items) {
          if (gone || !useVaultStore.getState().unlocked) return;
          try {
            const f = await vaultReadFile(toFull(root, it.rel));
            notes.push({ rel: it.rel, path: toFull(root, it.rel), title: it.rel.replace(/\.nqv$/i, "").split("/").pop() || it.rel, content: f.content.slice(0, MAX_NOTE_CHARS) });
          } catch { /* unreadable: no links from it */ }
        }
        if (!gone) setState({ notes, root });
      } catch { /* no vault */ }
    };
    const soon = () => { clearTimeout(timer); timer = setTimeout(() => void load(), 800); };
    void load();
    window.addEventListener(VAULT_CHANGED_EVENT, soon);
    window.addEventListener("vault:file-saved", soon);
    return () => { gone = true; clearTimeout(timer); window.removeEventListener(VAULT_CHANGED_EVENT, soon); window.removeEventListener("vault:file-saved", soon); };
  }, [unlocked]);
  return state;
}

/**
 * "Linked from": the notes that link to this one (by `[[Title]]` or a Markdown link), under the preview. Looks
 * through the open notes and, while the vault is unlocked, its Markdown notes. Hidden when nothing links here.
 */
export function Backlinks({ tab }: { tab: Tab | undefined }) {
  const tabs = useAppStore((s) => s.tabs);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const { notes, root } = useVaultNotes();
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(OPEN_KEY) !== "0"; } catch { return true; } });

  const links = useMemo(() => {
    if (!tab || (tab.kind && tab.kind !== "note")) return [];
    const openPaths = new Set(tabs.map((t) => t.filePath?.replace(/\\/g, "/")).filter(Boolean));
    const sources: LinkSource[] = [
      ...tabs.filter((t) => (!t.kind || t.kind === "note") && !t.vaultLocked && (!t.vaultExt || t.vaultExt === "md")).map((t) => ({ id: `tab:${t.id}`, title: noteName(t.title), content: t.content })),
      ...notes.filter((n) => !openPaths.has(n.path)).map((n) => ({ id: `vault:${n.rel}`, title: n.title, content: n.content })),
    ];
    return findBacklinks(noteName(tab.title), `tab:${tab.id}`, sources);
  }, [tab, tabs, notes]);

  if (!links.length) return null;
  const toggle = () => setOpen((o) => { try { localStorage.setItem(OPEN_KEY, o ? "0" : "1"); } catch { /* storage unavailable */ } return !o; });
  const go = (id: string) => {
    if (id.startsWith("tab:")) setActiveTab(id.slice(4));
    else if (root) void openEntry(root, id.slice(6));
  };

  return (
    <section aria-label="Backlinks" data-backlinks="" className="not-prose mt-10 border-t border-[var(--color-border)] pt-3 text-sm">
      <button type="button" onClick={toggle} aria-expanded={open}
              className="flex items-center gap-1.5 rounded-md px-1 py-0.5 text-xs font-semibold uppercase tracking-wide text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
        <ChevronRight size={13} aria-hidden className={`transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
        Linked from {links.length} {links.length === 1 ? "note" : "notes"}
      </button>
      {open && (
        <ul className="mt-2 flex flex-col gap-1">
          {links.map((l) => (
            <li key={l.id}>
              <button type="button" onClick={() => go(l.id)}
                      className="group flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-[var(--color-bg-tertiary)]">
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="truncate font-medium text-[var(--color-primary)] group-hover:underline">{l.title}</span>
                  {l.id.startsWith("vault:") && <Lock size={11} aria-label="In the vault" className="shrink-0 text-[var(--color-text-muted)]" />}
                  {l.count > 1 && <span className="shrink-0 text-xs text-[var(--color-text-muted)] tabular-nums">· {l.count} links</span>}
                </span>
                {l.snippet && (
                  <span className="flex items-start gap-1 min-w-0 text-xs text-[var(--color-text-muted)]">
                    <CornerDownRight size={11} aria-hidden className="mt-0.5 shrink-0" />
                    <span className="line-clamp-2">{l.snippet}</span>
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
