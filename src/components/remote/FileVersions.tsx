import { lazy, Suspense, useEffect, useState } from "react";
import { History, GitCompare, RotateCcw } from "lucide-react";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import {
  bytesFromBase64,
  decodeText,
  MAX_TEXT_BYTES,
  remoteHistory,
  sftpRead,
  type RemoteRevision,
} from "../../lib/sftp";

const Diff = lazy(() => import("../../lib/monacoWorkers").then((m) => ({ default: m.DiffEditor })));
const key = "notiq.remote.revisions";
export function retentionDays() {
  const value = Number(localStorage.getItem(key+".days"));
  return [7,30,90].includes(value) ? value : 0;
}
export function retention() {
  const n = Number(localStorage.getItem(key));
  return [5, 10, 20].includes(n) ? n : 0;
}

export function FileVersions({
  session,
  path,
  draft,
  light,
  compare,
  onClose,
  onRestore,
}: {
  session: number;
  path: string;
  draft: string;
  light: boolean;
  compare: boolean;
  onClose: () => void;
  onRestore: (text: string) => void;
}) {
  const [rows, setRows] = useState<RemoteRevision[]>([]);
  const [index, select] = useState(0);
  const [error, fail] = useState("");
  const [busy, wait] = useState(true);
  const [days, setDays] = useState(retentionDays);
  const [keep, change] = useState(retention);
  const [confirm, ask] = useState<"clear" | "restore" | null>(null);
  useEffect(() => {
    let current = true;
    const read = async () => {
      if (!compare) return remoteHistory(session, path, retention() || undefined, retentionDays());
      const r = await sftpRead(session, path, MAX_TEXT_BYTES);
      const text = decodeText(bytesFromBase64(r.data));
      if (text === null) throw Error("The server file is no longer text.");
      return [{ at: Date.now(), text }];
    };
    read()
      .then((v) => {
        if (current) setRows(v);
      })
      .catch((e) => {
        if (current) fail(String(e));
      })
      .finally(() => {
        if (current) wait(false);
      });
    return () => {
      current = false;
    };
  }, [session, path, compare]);
  const selected = rows[index];
  async function configure(n: number, clear = false, age = days) {
    wait(true);
    try {
      if (clear || n) setRows(await remoteHistory(session, path, clear ? 0 : n, age));
      if (!clear) {
        localStorage.setItem(key, String(n));
        localStorage.setItem(key+".days",String(age));
        setDays(age);
        change(n);
      }
      select(0);
      fail("");
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Dialog
      title={compare ? "Compare with server" : "File history"}
      icon={compare ? <GitCompare /> : <History />}
      size={1040}
      onClose={onClose}
    >
      <DialogBody>
        <p className="truncate font-mono text-xs mb-3" title={path}>
          {path}
        </p>
        {!compare && (
          <div className="flex flex-wrap items-center gap-3 text-sm mb-3">
            <label>
              Before remote saves
              <select
                disabled={busy}
                className="ml-2 bg-[var(--color-bg)] rounded-md border border-[var(--color-border)] p-1"
                value={keep}
                onChange={(e) => void configure(Number(e.target.value))}
              >
                <option value={0}>Backups off</option>
                {[5, 10, 20].map((n) => (
                  <option key={n} value={n}>
                    Keep last {n} per file
                  </option>
                ))}
              </select>
            </label>
            {!!keep && <label>Expire after
              <select aria-label="Backup retention period" disabled={busy} value={days} className="ml-2 bg-[var(--color-bg)] rounded-md border border-[var(--color-border)] p-1"
                onChange={(e)=>void configure(keep,false,Number(e.target.value))}>
                <option value={0}>No time limit</option>
                {[7,30,90].map(n=><option key={n} value={n}>{n} days</option>)}
              </select>
            </label>}
            <span className="text-xs text-[var(--color-text-muted)]">
              All servers on this device · Vault encrypted · Limits apply when you open history or back up a file.
            </span>
            {rows.length > 0 && (
              <DialogButton disabled={busy} onClick={() => ask("clear")}>
                Clear this file’s history
              </DialogButton>
            )}
          </div>
        )}
        {busy ? (
          "Loading…"
        ) : error ? (
          <p role="alert">{error}</p>
        ) : !selected ? (
          <p className="py-8 text-center">No versions yet. Enable backups to keep a copy before saving.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 text-xs font-semibold py-2">
              {compare ? (
                "Server now"
              ) : (
                <select
                  aria-label="Saved version"
                  className="bg-[var(--color-bg)]"
                  value={index}
                  onChange={(e) => select(Number(e.target.value))}
                >
                  {rows.map((r, i) => (
                    <option key={i} value={i}>
                      {new Date(r.at).toLocaleString()} · {new Blob([r.text]).size} bytes
                    </option>
                  ))}
                </select>
              )}
              <span>Your editor</span>
            </div>
            <Suspense fallback="Loading comparison…">
              <Diff
                height="45vh"
                original={selected.text}
                modified={draft}
                theme={light ? "vs" : "vs-dark"}
                options={{
                  readOnly: true,
                  originalEditable: false,
                  automaticLayout: true,
                  renderSideBySide: true,
                  useInlineViewWhenSpaceIsLimited: false,
                  ignoreTrimWhitespace: false,
                  minimap: { enabled: false },
                }}
              />
            </Suspense>
          </>
        )}
      </DialogBody>
      <DialogFooter>
        <DialogButton cancel onClick={onClose}>
          Close
        </DialogButton>
        {!compare && selected && !error && (
          <DialogButton
            variant="primary"
            icon={<RotateCcw size={14} />}
            disabled={busy || draft === selected.text}
            onClick={() => ask("restore")}
          >
            Restore version
          </DialogButton>
        )}
      </DialogFooter>
      {confirm && (
        <ConfirmDialog
          title={confirm === "clear" ? "Clear saved versions?" : "Restore this version?"}
          message={
            confirm === "clear"
              ? "All encrypted backups of this file on this device will be removed."
              : "This replaces your draft and saves the selected version on the server. Protected files still require approval."
          }
          danger
          confirmLabel={confirm === "clear" ? "Clear history" : "Restore and save"}
          cancelLabel="Cancel"
          onCancel={() => ask(null)}
          onConfirm={() => {
            ask(null);
            if (confirm === "clear") void configure(keep, true);
            else onRestore(selected.text);
          }}
        />
      )}
    </Dialog>
  );
}
