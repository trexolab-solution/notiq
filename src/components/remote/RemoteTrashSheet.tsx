import { useCallback, useEffect, useRef, useState } from "react";
import { ArchiveRestore, File, Folder, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { X } from "lucide-react";
import { DialogButton } from "../ui/Dialog";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { RowIconButton } from "../vault/ListEditor";
import { toast } from "../../lib/toast";
import { formatBytes } from "../../lib/vaultBackup";
import {
  formatModified, sftpErrorMessage, sftpTrashDelete, sftpTrashEmpty, sftpTrashList, sftpTrashRestore, SFTP_EXISTS, type TrashItem,
} from "../../lib/sftp";

type Confirm = { kind: "forever"; item: TrashItem } | { kind: "empty" } | null;

/**
 * The server's Trash as a sheet on the right of the file manager: what was deleted from it, with Restore, Delete forever
 * and Empty Trash. The folder stays visible and usable beside it.
 */
export function RemoteTrashSheet({ session, server, onClose, onChanged, onCount, refreshKey = 0 }: {
  session: number;
  server: string;
  onClose: () => void;
  /** Something was put back: the folder listing behind the dialog may be stale. */
  onChanged: () => void;
  /** How many items the Trash holds, each time the list is (re)loaded, for the button's state. */
  onCount?: (n: number) => void;
  /** Changes whenever the Trash may have changed elsewhere; the list reloads then. */
  refreshKey?: number;
}) {
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState(false);
  // Escape closes the sheet, unless a question is open on top of it (that one takes the key).
  useEscapeKey(onClose, confirm === null);

  // True while the list is being (re)read; the old list stays on screen meanwhile.
  const [refreshing, setRefreshing] = useState(false);
  const latest = useRef(0);
  const load = useCallback(async () => {
    const mine = ++latest.current;
    setRefreshing(true);
    try {
      const list = await sftpTrashList(session);
      if (mine !== latest.current) return; // a newer reload is on its way
      setItems(list); setError(""); onCount?.(list.length);
    } catch (e) {
      if (mine !== latest.current) return;
      setError(sftpErrorMessage(e)); setItems((old) => old ?? []);
    } finally { if (mine === latest.current) setRefreshing(false); }
  }, [session, onCount]);
  // Also when the file manager says the Trash changed (something was deleted or replaced while this sheet is open).
  useEffect(() => { void load(); }, [load, refreshKey]);

  const run = async (job: () => Promise<void>, done: string, changed = false) => {
    if (busy) return;
    setBusy(true);
    try { await job(); toast.success(done); if (changed) onChanged(); await load(); }
    catch (e) {
      const m = sftpErrorMessage(e);
      toast.error(m === SFTP_EXISTS ? "Something with that name is already at the original location. Rename or move it first." : m);
    } finally { setBusy(false); }
  };

  const restore = (i: TrashItem) => run(() => sftpTrashRestore(session, i.id), `Restored “${i.id}” to ${i.original}`, true);
  const empty = items?.length ?? 0;

  return (
    <>
      <aside className="remote-sheet absolute inset-y-0 right-0 z-30 flex flex-col w-96 max-w-full bg-[var(--color-bg-secondary)] border-l border-[var(--color-border)] shadow-2xl"
             aria-label={`Trash on ${server}`}>
        <header className="rf-gutter flex items-center gap-2 h-12 shrink-0 border-b border-[var(--color-border)]">
          <div className="flex-1 min-w-0">
            <h2 className="text-sm font-semibold leading-tight">Trash</h2>
            <p className="truncate text-[11px] text-[var(--color-text-muted)]">{server}</p>
          </div>
          <RowIconButton label="Reload the Trash" tooltip="Reload" disabled={refreshing || busy}
                         icon={<RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />} onClick={() => void load()} />
          <RowIconButton label="Close the Trash" tooltip="Close (Esc)" icon={<X size={15} />} onClick={onClose} />
        </header>

        {(busy || (refreshing && items !== null)) && (
          <p className="rf-gutter flex items-center gap-2 py-1.5 text-[11px] text-[var(--color-text-muted)] border-b border-[var(--color-border)]" role="status">
            <Loader2 size={12} className="animate-spin" aria-hidden />{busy ? "Working on the server…" : "Updating…"}
          </p>
        )}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {items === null && <p className="p-4 text-sm text-[var(--color-text-muted)]" role="status">Loading the Trash…</p>}
          {error && <p className="p-4 text-sm text-[var(--color-danger)]" role="alert">{error}</p>}
          {items !== null && !error && items.length === 0 && (
            <p className="px-6 py-12 text-center text-sm text-[var(--color-text-muted)]">The Trash is empty. Items you delete from the file manager are kept here until you empty it.</p>
          )}
          {items !== null && items.length > 0 && (
            <ul className="divide-y divide-[var(--color-border)]" aria-label="Items in the Trash">
              {items.map((i) => (
                <li key={i.id} className="rf-gutter flex items-center gap-3 py-2.5">
                  <span className={i.kind === "dir" ? "text-[var(--color-primary)]" : "text-[var(--color-text-muted)]"} aria-hidden>
                    {i.kind === "dir" ? <Folder size={16} /> : <File size={16} />}
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="truncate text-sm">{i.id}</p>
                    <p className="truncate text-[11px] text-[var(--color-text-muted)]">{i.original || "Original place unknown"}</p>
                    <p className="truncate text-[11px] text-[var(--color-text-muted)]">
                      {i.deleted ? `Deleted ${formatModified(i.deleted)}` : "Deleted"}{i.kind === "file" ? ` · ${formatBytes(i.size)}` : ""}
                    </p>
                  </div>
                  <RowIconButton label={`Restore ${i.id}`} tooltip={i.original ? "Restore to its original place" : "Can't restore: it has no record of where it came from"} icon={<ArchiveRestore size={15} />} disabled={busy || !i.original}onClick={() => void restore(i)} />
                  <RowIconButton label={`Delete ${i.id} forever`} tooltip="Delete forever" icon={<Trash2 size={15} />} danger disabled={busy} onClick={() => setConfirm({ kind: "forever", item: i })} />
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="rf-gutter flex items-center justify-between gap-2 h-12 shrink-0 border-t border-[var(--color-border)]">
          <span className="text-xs text-[var(--color-text-muted)]">{empty ? `${empty} item${empty === 1 ? "" : "s"}` : ""}</span>
          <DialogButton variant="danger" icon={<Trash2 size={13} />} disabled={empty === 0 || busy} onClick={() => setConfirm({ kind: "empty" })}>Empty Trash</DialogButton>
        </footer>
      </aside>

      {confirm?.kind === "forever" && (
        <ConfirmDialog title={`Delete “${confirm.item.id}” forever?`}
                       message={`It will be permanently deleted from ${server}${confirm.item.kind === "dir" ? ", together with everything inside it" : ""}. This can't be undone.`}
                       icon="danger" danger confirmLabel="Delete forever" zClassName="z-[70]"
                       onConfirm={() => { const i = confirm.item; setConfirm(null); void run(() => sftpTrashDelete(session, i.id), `Deleted “${i.id}” forever`); }}
                       onCancel={() => setConfirm(null)} />
      )}
      {confirm?.kind === "empty" && (
        <ConfirmDialog title="Empty the Trash?" message={`All ${empty} item${empty === 1 ? "" : "s"} in the Trash will be permanently deleted from ${server}. This can't be undone.`}
                       icon="danger" danger confirmLabel="Empty Trash" zClassName="z-[70]"
                       onConfirm={() => { setConfirm(null); void run(() => sftpTrashEmpty(session), "The Trash is empty"); }}
                       onCancel={() => setConfirm(null)} />
      )}
    </>
  );
}
