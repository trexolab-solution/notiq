import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileVersions, retention, retentionDays } from "./FileVersions";
import { History, GitCompare, Replace, Search, AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, Download, FileQuestion, RefreshCw, Save } from "lucide-react";
import { DialogButton } from "../ui/Dialog";
import { RowIconButton } from "../vault/ListEditor";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { SudoSaveDialog } from "./SudoSaveDialog";
import { SegmentedControl } from "../ui/SegmentedControl";
import { MarkdownView } from "./MarkdownView";
import { CsvTable } from "./CsvTable";
import { previewKind } from "../../lib/remotePreview";
import { toast } from "../../lib/toast";
import { getFilesPrefs } from "../../lib/filesPrefs";
import { formatBytes } from "../../lib/vaultBackup";
import { getLanguageFromPath } from "../../lib/language";
import { isLightTheme } from "../../lib/themes";
import {
  bytesFromBase64, decodeText, imageMime, isPdf, MAX_IMAGE_BYTES, MAX_PDF_BYTES, MAX_TEXT_BYTES, sftpErrorMessage, sftpProps, sftpRead, sftpWrite,
  SFTP_CHANGED, SFTP_TOO_BIG, type RemoteFileData, isSudoSaveOffer, sftpWriteSudo, type SudoSaveAuth, type SudoSaveOffer,
} from "../../lib/sftp";

// A remote file can be the first editor opened. Configure the offline loader
// before mounting Monaco, without loading it for image, PDF or table previews.
const Editor = lazy(() => import("../../lib/monacoWorkers"));
/** How often an open text file is checked for changes on the server. */
export const CHANGE_POLL_MS = 5000;

type Loaded =
  | { kind: "loading" }
  | { kind: "image"; url: string; bytes: number }
  | { kind: "pdf"; url: string; bytes: number }
  | { kind: "text"; text: string; mtime: number | null }
  | { kind: "unsupported"; why: string };

interface Props {
  /** The open connection and the file's full remote path. */
  session: number;
  path: string;
  name: string;
  /** Back to the folder (called after any unsaved-changes question was answered). */
  onClose: () => void;
  onDownload: () => void;
  /** The file was saved: the folder's size and date columns are stale. */
  onSaved: () => void;
  /** The vault is locked: the viewer's own questions wait (they would show above the lock curtain). */
  locked?: boolean;
  /** The names of the files in this folder, in the order the folder shows them (folders left out); enables previous / next. */
  siblings?: string[];
  /** Open another file of the folder (called after any unsaved-changes question was answered). */
  onNavigate?: (name: string) => void;
}

/** The preloaded neighbours kept at a time. */
const CACHE_MAX = 4;
/** Where the focus is typing or choosing: the arrow keys belong to it, not to the gallery. */
const ownsArrows = (t: EventTarget | null) =>
  t instanceof HTMLElement && !!t.closest("input, textarea, select, [contenteditable=true], [role=radio], .monaco-editor");

/**
 * Opens a remote file inside the file manager: pictures and PDFs are shown, text is edited in the editor and saved straight
 * back to the server. A Markdown file also opens as a page (Edit / Preview) and a CSV or TSV file as a table (Text /
 * Table); the preview follows what is typed, saved or not. Anything else (binary, too big) says so and offers the download.
 */
export function RemoteFileViewer({ session, path, name, onClose, onDownload, onSaved, locked = false, siblings, onNavigate }: Props) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const [draft, setDraft] = useState("");
  const [versions, showVersions] = useState<"history" | "compare" | null>(null);
  const editor = useRef<import("monaco-editor").editor.IStandaloneCodeEditor | null>(null);
  const [cursor, position] = useState({ lineNumber: 1, column: 1 });
  const [bom, setBom] = useState(false);
  useEffect(() => { showVersions(null); }, [locked, path]);
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);
  const [sudo, setSudo] = useState<SudoSaveOffer | null>(null);
  /** True from a successful save until the next edit, for the "All changes saved" status. */
  const [justSaved, setJustSaved] = useState(false);
  const [confirm, setConfirm] = useState<"discard" | "overwrite" | null>(null);
  /** Where to go once "Discard changes" is confirmed: back to the folder (null) or to another file. */
  const pendingNav = useRef<string | null>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  /** Files read ahead (the neighbours of the open one), by path, so stepping to a picture is instant. */
  const cache = useRef(new Map<string, Promise<RemoteFileData>>());
  const mtime = useRef<number | null>(null);
  const urlRef = useRef<string | null>(null);

  const dirty = loaded.kind === "text" && draft !== saved;
  useEffect(() => { setSudo(null); }, [session, path, locked, draft]);
  /** The file's modified time on the server when it was seen to change since it was opened (or saved here). */
  const [changedAt, setChangedAt] = useState<number | null>(null);
  const mime = useMemo(() => imageMime(name), [name]);
  const pdf = useMemo(() => isPdf(name), [name]);
  /** The most the file may be to open here, by what it is. */
  const limit = pdf ? MAX_PDF_BYTES : mime ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES;
  /** How the text can also be shown (a page, a table), and which of the two views is open: a preview first. */
  const kind = useMemo(() => previewKind(name), [name]);
  const [view, setView] = useState<"edit" | "preview">("preview");
  const previewing = kind != null && view === "preview";
  const prefs = useMemo(() => getFilesPrefs(), []);

  const idx = siblings ? siblings.indexOf(name) : -1;
  const count = siblings?.length ?? 0;
  const canNav = !!onNavigate && idx >= 0 && count > 1;
  const dirOf = path.slice(0, path.length - name.length);

  const load = useCallback(async (fresh = false) => {
    const mine = ++seq.current;
    setLoaded({ kind: "loading" });
    setView("preview"); setJustSaved(false);
    if (urlRef.current) { URL.revokeObjectURL(urlRef.current); urlRef.current = null; }
    try {
      const hit = fresh ? undefined : cache.current.get(path);
      cache.current.delete(path);
      const r = await (hit ?? sftpRead(session, path, limit));
      if (mine !== seq.current) return;
      const bytes = bytesFromBase64(r.data);
      if (pdf) {
        // The system's own PDF viewer shows it (pages, zoom, search, print), from a blob address made here.
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
        urlRef.current = url;
        setLoaded({ kind: "pdf", url, bytes: bytes.length });
        return;
      }
      if (mime) {
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
        urlRef.current = url;
        setLoaded({ kind: "image", url, bytes: bytes.length });
        return;
      }
      const text = decodeText(bytes);
      if (text === null) { setLoaded({ kind: "unsupported", why: "This is a binary file, so it can't be shown as text. Download it to open it." }); return; }
      setBom(bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191);
      mtime.current = r.mtime;
      setChangedAt(null);
      setDraft(text); setSaved(text);
      setLoaded({ kind: "text", text, mtime: r.mtime });
    } catch (e) {
      if (mine !== seq.current) return;
      const m = sftpErrorMessage(e);
      setLoaded({ kind: "unsupported", why: m === SFTP_TOO_BIG
        ? `This file is too large to open here (the limit is ${formatBytes(limit)}). Download it instead.` : m });
    }
  }, [session, path, mime, pdf, limit]);

  useEffect(() => {
    void load();
    return () => { seq.current++; if (urlRef.current) URL.revokeObjectURL(urlRef.current); };
  }, [load]);

  // While a text file is open, notice when it changes on the server (someone else, a deploy, a log rotation): every
  // few seconds while the window is in view, and at once when it comes back. Only the file's details are read.
  const isText = loaded.kind === "text";
  useEffect(() => {
    if (!isText || locked) return;
    let busy = false;
    const check = async () => {
      if (busy || document.visibilityState !== "visible" || mtime.current == null) return;
      busy = true;
      try {
        const [p] = await sftpProps(session, [path]);
        const was = mtime.current;
        if (p && p.mtime != null && was != null && p.mtime !== was) setChangedAt(p.mtime);
      } catch { /* gone or unreadable: saving will say so */ }
      finally { busy = false; }
    };
    const t = setInterval(() => { void check(); }, CHANGE_POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("focus", onVisible); };
  }, [isText, locked, session, path]);

  // Read the neighbouring pictures ahead, so ← / → shows them at once.
  const loadedKind = loaded.kind;
  useEffect(() => {
    if (!canNav || loadedKind !== "image") return;
    for (const d of [1, -1]) {
      const n = siblings![(idx + d + count) % count];
      const p = dirOf + n;
      if (n === name || cache.current.has(p) || !imageMime(n)) continue;
      const pr = sftpRead(session, p, MAX_IMAGE_BYTES);
      pr.catch(() => cache.current.delete(p));
      cache.current.set(p, pr);
      while (cache.current.size > CACHE_MAX) cache.current.delete(cache.current.keys().next().value!);
    }
  }, [canNav, loadedKind, idx, count, siblings, dirOf, name, session]);

  // A new file takes the focus, so the keys keep working after a step (and the editor, if it opens, can take it from here).
  useEffect(() => { regionRef.current?.focus({ preventScroll: true }); }, [path]);

  const save = useCallback(async (force = false, auth?: SudoSaveAuth, replacement?: string) => {
    if ((replacement == null && !dirty) || loaded.kind !== "text" || saving || locked || (!!auth !== !!sudo)) return;
    const mine = seq.current;
    const next = replacement ?? draft;
    const wire = (bom ? "\uFEFF" : "") + next;
    setSaving(true);
    try {
      const updated = sudo && auth
        ? await sftpWriteSudo(session, path, wire, saved, sudo.ticket, auth)
        : await sftpWrite(session, path, wire, mtime.current, force, true, (bom ? "\uFEFF" : "") + saved, retention(), retentionDays());
      if (mine !== seq.current) return;
      mtime.current = updated;
      setChangedAt(null);
      setSaved(next);
      setJustSaved(true);
      onSaved();
    } catch (e) {
      if (mine !== seq.current) return;
      if (!auth && isSudoSaveOffer(e)) setSudo(e);
      else if (sftpErrorMessage(e) === SFTP_CHANGED) { setChangedAt(-1); setConfirm("overwrite"); }
      else toast.error(sftpErrorMessage(e));
    } finally {
      if (auth) setSudo(null);
      setSaving(false);
    }
  }, [dirty, bom, loaded.kind, saving, locked, sudo, session, path, draft, saved, onSaved]);

  const close = () => { if (dirty) { pendingNav.current = null; setConfirm("discard"); } else onClose(); };
  /** Step to the previous / next file (wrapping round), or jump to the first / last; unsaved edits are asked about first. */
  const go = (to: "prev" | "next" | "first" | "last") => {
    if (!canNav) return;
    const i = to === "first" ? 0 : to === "last" ? count - 1 : (idx + (to === "next" ? 1 : -1) + count) % count;
    const n = siblings![i];
    if (n === name) return;
    if (dirty) { pendingNav.current = n; setConfirm("discard"); } else onNavigate!(n);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (versions || sudo) { e.stopPropagation(); return; }
    if (confirm || saving) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void save(); }
    else if (e.key === "Escape" && !confirm) { e.stopPropagation(); close(); }
    else if (!confirm && canNav && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const to = { ArrowLeft: "prev", ArrowRight: "next", Home: "first", End: "last" }[e.key] as "prev" | "next" | "first" | "last" | undefined;
      if (!to) return;
      // Plain keys stay with a text field, the editor and unsaved work; Alt + ← / → always steps (after the question).
      const alt = e.altKey && (to === "prev" || to === "next");
      if (e.altKey ? !alt : (dirty || ownsArrows(e.target))) return;
      e.preventDefault(); e.stopPropagation(); go(to);
    }
  };

  const light = (() => { try { return isLightTheme(localStorage.getItem("pref:theme") ?? ""); } catch { return false; } })();

  return (
    <div ref={regionRef} tabIndex={-1} role="region" aria-label={`Viewing ${name}`} onKeyDown={onKey}
         className="absolute inset-0 z-10 flex flex-col bg-[var(--color-bg)] outline-none">
      <div className="rf-gutter flex items-center gap-1 py-1.5 border-b border-[var(--color-border)]" role="toolbar" aria-label="File actions">
        <RowIconButton label="Back" disabled={saving} tooltip="Back to the folder (Esc)" icon={<ArrowLeft size={15} />} onClick={close} />
        <span className="w-px h-5 mx-1.5 bg-[var(--color-border)]" aria-hidden />
        {canNav && <>
          <RowIconButton label="Previous file" disabled={saving} tooltip="Previous file (\u2190)" icon={<ChevronLeft size={15} />} onClick={() => go("prev")} />
          <RowIconButton label="Next file" disabled={saving} tooltip="Next file (\u2192)" icon={<ChevronRight size={15} />} onClick={() => go("next")} />
        </>}
        <span className="flex-1 min-w-0 truncate text-sm font-medium" title={name}>
          {name}
        </span>
        {canNav && <span className="shrink-0 text-xs tabular-nums text-[var(--color-text-muted)]" aria-label={`File ${idx + 1} of ${count}`}>{idx + 1} / {count}</span>}
        {loaded.kind === "text" && kind && (
          <SegmentedControl<"edit" | "preview"> aria-label={kind === "markdown" ? "Markdown view" : "CSV view"} value={view} onChange={setView}
            options={kind === "markdown" ? [{ value: "edit", label: "Edit" }, { value: "preview", label: "Preview" }] : [{ value: "edit", label: "Text" }, { value: "preview", label: "Table" }]} />
        )}
        {loaded.kind === "text" && (
          <span className={`shrink-0 text-xs ${dirty ? "text-[var(--color-warning,#d97706)]" : "text-[var(--color-text-muted)]"}`} role="status">
            {saving ? "Saving…" : dirty ? "Unsaved changes" : justSaved ? "All changes saved" : ""}
          </span>
        )}
        <RowIconButton label="Reload" tooltip="Reload from the server" icon={<RefreshCw size={15} />} disabled={dirty} onClick={() => void load(true)} />
        <RowIconButton label="Download" icon={<Download size={15} />} onClick={onDownload} />
        {loaded.kind === "text" && (
          <RowIconButton label="Save" tooltip={saving ? "Saving…" : "Save to the server (Ctrl+S)"} icon={<Save size={15} />} disabled={!dirty || saving}
                         className={dirty ? "!bg-[var(--color-primary)] !text-[var(--color-bg)] hover:!bg-[var(--color-primary-hover)]" : ""} onClick={() => void save()} />
        )}
      </div>

      {loaded.kind === "text" && <div className="rf-gutter flex items-center gap-1 py-1 border-b border-[var(--color-border)] text-xs text-[var(--color-text-muted)]">
        {!previewing && <>
          <RowIconButton label="Find" tooltip="Find (Ctrl+F)" icon={<Search size={14}/>} onClick={() => editor.current?.trigger("toolbar","actions.find",null)}/>
          <RowIconButton label="Replace" tooltip="Replace (Ctrl+H)" icon={<Replace size={14}/>} onClick={() => editor.current?.trigger("toolbar","editor.action.startFindReplaceAction",null)}/>
        </>}
        <RowIconButton label="Compare with server" icon={<GitCompare size={15}/>} disabled={saving} onClick={() => showVersions("compare")}/>
        <RowIconButton label="File history" icon={<History size={15}/>} disabled={saving} onClick={() => showVersions("history")}/>
        <span className="ml-auto tabular-nums">{!previewing && <>Ln {cursor.lineNumber}, Col {cursor.column} · </>}UTF-8{bom && " BOM"} · {draft.includes("\r\n") ? "CRLF" : "LF"}</span>
      </div>}
      {versions && !locked && <FileVersions session={session} path={path} light={light} draft={draft} compare={versions === "compare"} onClose={() => showVersions(null)}
        onRestore={text => { showVersions(null); const next = text.replace(/^\uFEFF/, ""); setDraft(next); setJustSaved(false); void save(false, undefined, next); }}/>}
      {changedAt !== null && loaded.kind === "text" && (
        <div role="alert" data-changed-banner=""
             className={`flex flex-wrap items-center gap-2 px-3 py-2 text-[13px] border-b ${dirty
               ? "bg-[var(--color-warning,#d97706)]/12 border-[var(--color-warning,#d97706)]/40"
               : "bg-[var(--color-primary)]/10 border-[var(--color-primary)]/30"}`}>
          <AlertTriangle size={14} className={dirty ? "text-[var(--color-warning,#d97706)]" : "text-[var(--color-primary)]"} aria-hidden />
          <span className="flex-1 min-w-0">
            {dirty
              ? <>This file was changed on the server while you were editing it. Reload to see that version (your changes here are lost), or keep yours: saving will ask before replacing it.</>
              : <>This file was changed on the server. Reload to see the new version.</>}
          </span>
          {dirty && <DialogButton onClick={() => setChangedAt(null)}>Keep mine</DialogButton>}
          <DialogButton variant={dirty ? "secondary" : "primary"} onClick={() => void load(true)}>{dirty ? "Reload, discard mine" : "Reload"}</DialogButton>
        </div>
      )}
      <div className="flex-1 min-h-0 relative">
        {loaded.kind === "loading" && <p className="m-auto absolute inset-0 grid place-items-center text-sm text-[var(--color-text-muted)]" role="status">Opening {name}…</p>}
        {loaded.kind === "image" && (
          <div className="absolute inset-0 overflow-auto grid place-items-center p-4 bg-[var(--color-bg-secondary)]">
            <img key={path} src={loaded.url} alt={name} className="max-w-full max-h-full object-contain" draggable={false} />
          </div>
        )}
        {loaded.kind === "pdf" && (
          <iframe title={name} src={loaded.url} className="absolute inset-0 h-full w-full border-0 bg-[var(--color-bg-secondary)]" />
        )}
        {loaded.kind === "text" && previewing && kind === "markdown" && <MarkdownView text={draft} />}
        {loaded.kind === "text" && previewing && kind === "table" && <CsvTable text={draft} name={name} />}
        {loaded.kind === "text" && !previewing && (
          <Suspense fallback={<p className="absolute inset-0 grid place-items-center text-sm text-[var(--color-text-muted)]">Loading the editor…</p>}>
            <Editor value={draft} language={getLanguageFromPath(name)} theme={light ? "vs" : "vs-dark"}
                    onMount={instance => {
                      editor.current = instance;
                      position(instance.getPosition() ?? { lineNumber: 1, column: 1 });
                      instance.onDidChangeCursorPosition(e => position(e.position));
                    }}
                    onChange={(v) => { setDraft(v ?? ""); setJustSaved(false); }}
                    options={{ readOnly: saving || locked, minimap: { enabled: false }, fontSize: prefs.editorFontSize, wordWrap: prefs.editorWrap ? "on" : "off", scrollBeyondLastLine: false, automaticLayout: true }} />
          </Suspense>
        )}
        {loaded.kind === "unsupported" && (
          <div className="absolute inset-0 grid place-items-center px-6 text-center">
            <div>
              <FileQuestion size={28} className="mx-auto text-[var(--color-text-muted)]" aria-hidden />
              <p className="mt-3 text-sm">{loaded.why}</p>
              <div className="mt-4 flex justify-center"><DialogButton variant="primary" icon={<Download size={13} />} onClick={onDownload}>Download</DialogButton></div>
            </div>
          </div>
        )}
      </div>

      {sudo && !locked && (
        <SudoSaveDialog path={path} server={sudo.server} busy={saving} onCancel={() => setSudo(null)}
                        onApprove={auth => void save(false, auth)} />
      )}
      {confirm === "discard" && !locked && (
        <ConfirmDialog title="Discard unsaved changes?" message={`Your changes to \u201c${name}\u201d haven't been saved to the server and will be lost.`}
                       confirmLabel="Discard changes" cancelLabel="Keep editing" danger
                       onConfirm={() => { const n = pendingNav.current; pendingNav.current = null; setConfirm(null); setDraft(saved); if (n) onNavigate?.(n); else onClose(); }} onCancel={() => { pendingNav.current = null; setConfirm(null); }} />
      )}
      {confirm === "overwrite" && !locked && (
        <ConfirmDialog title="This file changed on the server" message={`\u201c${name}\u201d was modified on the server after you opened it. If you save now, those newer changes are overwritten by your version.`}
                       discardLabel="Compare" onDiscard={() => { setConfirm(null); showVersions("compare"); }}
                       confirmLabel="Overwrite" cancelLabel="Cancel" danger
                       onConfirm={() => { setConfirm(null); void save(true); }} onCancel={() => setConfirm(null)} />
      )}
    </div>
  );
}
