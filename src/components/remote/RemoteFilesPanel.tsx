import { RemoteSearch } from "./RemoteSearch";
import { filePlace, resumeFile, resumed, serverKey } from "../../lib/workspaceRestore";
import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open as pickFiles, save as pickSave } from "@tauri-apps/plugin-dialog";
import { Loader2, Upload } from "lucide-react";
import { DndContext, DragOverlay, PointerSensor, pointerWithin, useSensor, useSensors } from "@dnd-kit/core";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { ContextMenu } from "../ui/ContextMenu";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { DropHighlight, useDropTarget } from "../ui/DropZone";
import { RemoteFileTable } from "./RemoteFileTable";
import { RemoteFileGrid } from "./RemoteFileGrid";
import { RemoteFileViewer } from "./RemoteFileViewer";
import { PermissionsDialog } from "./PermissionsDialog";
import { PropertiesDialog } from "./PropertiesDialog";
import { RemoteTrashSheet } from "./RemoteTrashSheet";
import type { EntryDrag, EntryDrop } from "./useEntryDnd";
import { RemoteTransfers } from "./RemoteTransfers";
import { toast } from "../../lib/toast";
import { isReloadKey } from "../../lib/blockReload";
import { getFilesPrefs, setFilesPrefs, type FilesView, type GridSize } from "../../lib/filesPrefs";
import { getFileName, joinPath } from "../../lib/pathUtils";
import type { SshTarget } from "../../lib/sshConnect";
import {
  archiveStem, archiveTarget, type ArchiveTools, clipboardFiles, clipboardStash, defaultArchiveName, joinRemote, parentRemote, sftpArchiveTools, sftpCancel, sftpCompress, sftpDownload, sftpDownloadZip, zipDownloadName, sftpErrorMessage, sftpExtract,
  sftpChmod, sftpCopy, sftpMkdir, sftpMove, sftpRemove, sftpRename, sftpTrash, sftpTrashList, sftpUpload, sftpWrite, sortEntries, visibleEntries, isConnectionError, SFTP_EXISTS, SFTP_TRASH_FAILED,
  type RemoteEntry, type SortKey, type SortState,
} from "../../lib/sftp";
import { deleteMessage, deleteTitle } from "./panel/deleteText";
import { NameDialog } from "./panel/NameDialog";
import { RemotePathBar } from "./panel/RemotePathBar";
import { RemoteActionsToolbar } from "./panel/RemoteActionsToolbar";
import { MoveConflictDialog, ReplaceDialog, type MoveConflictAsk } from "./panel/ConflictDialogs";
import { ConnectFailed, ConnectingNote, ConnectionBanner } from "./panel/ConnectionStatus";
import { remoteMenuItems } from "./panel/remoteMenu";
import { useSftpSession } from "./panel/useSftpSession";
import { useTransfers, type ConflictMemo } from "./panel/useTransfers";
import { RemoteListSkeleton, useDelayed } from "./RemoteSkeleton";
import { LocalPane } from "./LocalPane";
import { RemoteTree } from "./RemoteTree";
import { formatBytes } from "../../lib/vaultBackup";
import { joinLocal, planSync, remoteLister, type SyncPlan } from "../../lib/localFiles";
import type { MoveChoice, Prompt } from "./panel/types";
import { LockCurtain } from "../vault/LockCurtain";
import { useVaultLocked, useVaultStore, VAULT_SESSIONS_ENDED_EVENT } from "../../store/vaultStore";

export { deleteTitle, deleteMessage } from "./panel/deleteText";

/** The name a pasted file gets: its own, or for the generic "image.png" of a screenshot a dated one. */
function pastedName(f: File): string {
  if (f.name && !/^image\.\w+$/i.test(f.name)) return f.name;
  const ext = (f.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "").slice(0, 5) || "png";
  const d = new Date(), p = (n: number) => String(n).padStart(2, "0");
  return `Pasted image ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.${ext}`;
}

/** The bytes of a pasted file as base64 (what the backend takes). */
function fileAsBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("Couldn't read the pasted file."));
    r.readAsDataURL(f);
  });
}

/**
 * The remote file manager for a saved SSH entry: browse folders, upload and download (also by dropping files
 * on it), make folders, rename and delete. It signs in like the terminal does; the secrets never reach this code.
 * It fills its parent, so it works in a tab and in a window of its own. `active` is false while its tab is hidden
 * (the panel stays mounted so the connection and the folder survive a switch to another tab).
 */
export function RemoteFilesPanel(props: PanelProps) {
  // When the vault is swapped the backend ends the session. The panel then starts over, so nothing the old session
  // showed (the listing, an open file, an unsaved edit) is left to read once the curtain lifts.
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    let dead = false;
    let off: (() => void) | undefined;
    void listen(VAULT_SESSIONS_ENDED_EVENT, () => setGeneration((n) => n + 1))
      .then((u) => { if (dead) u(); else off = u; });
    return () => { dead = true; off?.(); };
  }, []);
  return <FilesPanel key={generation} {...props} />;
}

interface PanelProps {
  target: SshTarget;
  active?: boolean;
  /** "Unlock" on the lock curtain. Each window unlocks in its own way. */
  onUnlock?: () => void;
  /** The toolbar's "Open SSH terminal" for this server, offered when given. Each window reaches the terminal its own way. */
  onOpenTerminal?: (target: SshTarget) => void;
  /** Offered in the toolbar when given: move this file manager to a window of its own. */
  onPopOut?: () => void;
}

function FilesPanel({ target, active = true, onPopOut, onUnlock, onOpenTerminal }: PanelProps) {
  const {
    phase, failure, title, path, entries, loading, selected, setSelected, link, nav, setNav, trashCount, setTrashCount,
    sid, busy, anchor, pathRef, reconnectRef, load, connect, reconnect,
  } = useSftpSession(target, active);
  const [searchOpen, searchFiles] = useState(false);
  const [center, showCenter] = useState(0);
  const { transfers, runTransfer, clearFinished, replace, setReplace } = useTransfers(reconnectRef);
  busy.current = transfers.some((t) => t.state === "running");
  const [sort, setSort] = useState<SortState>(() => { const p = getFilesPrefs(); return { key: p.sortKey, desc: p.sortDesc }; });
  const [filter, setFilter] = useState("");
  const [showHidden, setShowHidden] = useState(() => getFilesPrefs().showHidden);
  const [view, setViewState] = useState<FilesView>(() => getFilesPrefs().view);
  const [gridSize, setGridSizeState] = useState<GridSize>(() => getFilesPrefs().gridSize);
  // The layout is remembered: the last one picked here is what the next file manager opens with.
  const setView = (v: FilesView) => { setViewState(v); setFilesPrefs({ view: v }); };
  const setGridSize = (v: GridSize) => { setGridSizeState(v); setFilesPrefs({ gridSize: v }); };
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [deleting, setDeleting] = useState<RemoteEntry[] | null>(null);
  const [moveConflict, setMoveConflict] = useState<MoveConflictAsk | null>(null);
  const applyAll = useRef(false);
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: RemoteEntry | null } | null>(null);
  /** The file open in the viewer, with the folder it is in. */
  const [viewing, setViewing] = useState<{ entry: RemoteEntry; dir: string } | null>(null);
  const { copy } = useCopyToClipboard();
  /** Items cut for moving: where they are and their names. */
  const [clip, setClip] = useState<{ dir: string; names: string[]; /** Cut moves them on paste; copy leaves them and pastes a copy. */ mode: "cut" | "copy"; /** What the system clipboard held when these were cut. */ osSig: string } | null>(null);
  const [showTrash, setShowTrash] = useState(false);
  /** What a running action (delete, move, rename…) is doing, for the status bar; empty when idle. */
  const [working, setWorking] = useState("");
  /** Bumped whenever the Trash may have changed (see `refreshTrash`). */
  const [trashTick, setTrashTick] = useState(0);
  /** The items being dragged (to move them into a folder). */
  const [dragNames, setDragNames] = useState<string[] | null>(null);
  /** The folder tree beside the list (remembered). */
  const [tree, setTreeState] = useState(() => { try { return localStorage.getItem("pref:filesTree") === "1"; } catch { return false; } });
  const setTree = (v: boolean) => { setTreeState(v); try { localStorage.setItem("pref:filesTree", v ? "1" : "0"); } catch { /* storage unavailable */ } };
  /** Where the pointer was last seen while dragging (to tell whether an item was dropped on this PC's pane). */
  const lastPointer = useRef({ x: 0, y: 0 });
  /** Ctrl or Alt is held while dragging: the drop copies instead of moving. */
  const copyKey = useRef(false);
  const [dragCopy, setDragCopy] = useState(false);
  useEffect(() => {
    if (!dragNames) return;
    const on = (e: KeyboardEvent | PointerEvent) => {
      copyKey.current = e.ctrlKey || e.altKey; setDragCopy(copyKey.current);
      if ("clientX" in e) lastPointer.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("keydown", on); window.addEventListener("keyup", on); window.addEventListener("pointermove", on);
    return () => { window.removeEventListener("keydown", on); window.removeEventListener("keyup", on); window.removeEventListener("pointermove", on); };
  }, [dragNames]);
  /** This PC beside the server, and what a "Sync to server" would upload (asked before it starts). */
  const [dual, setDualState] = useState(() => getFilesPrefs().dualPane);
  const setDual = (v: boolean) => { setDualState(v); setFilesPrefs({ dualPane: v }); };
  const [localTick, setLocalTick] = useState(0);
  const [syncPlan, setSyncPlan] = useState<(SyncPlan & { from: string; to: string }) | null>(null);
  /** Items being deleted right now (they fade out with a red wash), and items that just arrived or were copied (a glow). */
  const [pendingDel, setPendingDel] = useState<ReadonlySet<string>>(() => new Set());
  const [flash, setFlash] = useState<ReadonlySet<string>>(() => new Set());
  const flashTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const rootEl = useRef<HTMLDivElement>(null);

  // While the vault is locked the panel is behind the curtain. Transfers carry on; nothing new may start, and the
  // dialogs (drawn outside the curtain) are not shown. Read through the ref after anything that waited.
  const locked = useVaultLocked();
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  // What was only waiting for a click is dropped. Questions of a running transfer stay, and come back after unlock.
  useEffect(() => {
    if (!locked) return;
    setMenu(null); setPrompt(null); setDeleting(null); setShowTrash(false); setEditingPath(null);
  }, [locked]);

  // Ctrl+F (Cmd+F) goes to this file manager's own Filter box, not to the web view's find bar. The editor of an open
  // file keeps its own find, and so does any dialog on top.
  useEffect(() => {
    if (phase !== "ready" || !active || viewing || locked) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "f") return;
      if (document.querySelector('[role="dialog"]')) return;
      const box = rootEl.current?.querySelector<HTMLInputElement>('input[aria-label="Filter files"]');
      if (!box) return;
      e.preventDefault();
      e.stopPropagation();
      box.focus();
      box.select();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [phase, active, viewing, locked]);

  // F5 and Ctrl+R reload this folder (the window itself never reloads: see lib/blockReload). Not while a dialog is
  // open, an open file's editor has the focus, or the panel is behind the lock curtain.
  useEffect(() => {
    if (phase !== "ready" || !active || viewing || locked) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isReloadKey(e) || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      void load(pathRef.current);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [phase, active, viewing, locked, load, pathRef]);

  // ── what is shown ────────────────────────────────────────────────────────────

  const shown = useMemo(() => sortEntries(visibleEntries(entries, filter, showHidden), sort), [entries, filter, showHidden, sort]);
  /** The open folder's sub-folders, for the tree. */
  const here = useMemo(() => entries.filter((e) => e.kind === "dir" && (showHidden || !e.name.startsWith("."))).map((e) => e.name), [entries, showHidden]);
  const picked = useMemo(() => shown.filter((e) => selected.has(e.name)), [shown, selected]);
  const pickedFiles = picked.filter((e) => e.kind !== "other");
  const ready = phase === "ready";
  const placeKey = serverKey(target);
  useEffect(() => {
    if (!ready || loading || !path) return;
    const place = resumeFile(target);
    if (place && path === place.dir) {
      resumed(target);
      const entry = entries.find(e => e.kind === "file" && e.name === place.name);
      if (entry) setViewing({entry, dir:path});
    }
    filePlace(placeKey, {dir:path, name:viewing?.entry.name});
  }, [placeKey, ready, loading, path, viewing, entries]);
  useEffect(() => () => filePlace(placeKey), [placeKey]);
  const trashOn = getFilesPrefs().useTrash;

  /** Makes `names` glow for a moment (and, with `pick`, selects them), scrolling the first into view. */
  const flashItems = (names: string[], pick = true) => {
    if (!names.length) return;
    window.clearTimeout(flashTimer.current);
    setFlash(new Set(names));
    if (pick) { setSelected(new Set(names)); anchor.current = names[0]; }
    requestAnimationFrame(() => {
      const row = rootEl.current?.querySelector<HTMLElement>(`[data-name="${CSS.escape(names[0])}"]`);
      row?.scrollIntoView?.({ block: "nearest" });
    });
    flashTimer.current = window.setTimeout(() => setFlash(new Set()), 1700);
  };
  const showSkeleton = useDelayed(loading && !working);
  /** Copies a path; when it is an item of this folder, that item glows so it is clear what was copied. */
  const copyText = (text: string) => {
    const r = copy(text);
    const name = text.slice(text.lastIndexOf("/") + 1);
    if (name && text === joinRemote(pathRef.current, name)) flashItems([name], false);
    return r;
  };

  /** Rubber-band selection: replaces the selection, or adds to what was selected when the drag began. */
  const marquee = (names: string[], additive: boolean, base: ReadonlySet<string>) => {
    anchor.current = names[0] ?? null;
    setSelected(new Set(additive ? [...base, ...names] : names));
  };
  /** The item the arrow keys move from: the one last clicked or reached by a key. */
  const cursor = useRef<string | null>(null);
  const select = (name: string, mode: "single" | "toggle" | "range") => {
    cursor.current = name;
    if (mode === "range" && anchor.current) {
      const a = shown.findIndex((e) => e.name === anchor.current), b = shown.findIndex((e) => e.name === name);
      if (a >= 0 && b >= 0) { setSelected(new Set(shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((e) => e.name))); return; }
    }
    anchor.current = name;
    setSelected((prev) => {
      if (mode === "toggle") { const n = new Set(prev); if (n.has(name)) n.delete(name); else n.add(name); return n; }
      return new Set([name]);
    });
  };

  /** Arrow keys, Home and End move the selection (with Shift they extend it), like a file explorer. */
  const moveCursor = (e: React.KeyboardEvent): boolean => {
    const k = e.key;
    const next = k === "ArrowDown" || (view === "grid" && k === "ArrowRight");
    const prev = k === "ArrowUp" || (view === "grid" && k === "ArrowLeft");
    if (!(next || prev || k === "Home" || k === "End") || e.altKey || e.ctrlKey || e.metaKey || !shown.length) return false;
    const at = shown.findIndex((x) => x.name === (cursor.current ?? picked[picked.length - 1]?.name));
    const i = k === "Home" ? 0 : k === "End" ? shown.length - 1
      : next ? (at < 0 ? 0 : Math.min(at + 1, shown.length - 1)) : (at < 0 ? shown.length - 1 : Math.max(at - 1, 0));
    const name = shown[i].name;
    select(name, e.shiftKey ? "range" : "single");
    rootEl.current?.querySelector<HTMLElement>(`[data-name="${CSS.escape(name)}"]`)?.scrollIntoView({ block: "nearest" });
    return true;
  };

  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: false }));
  /** Goes to a folder and remembers where it came from for the back button. */
  const navigate = (want: string) => {
    const here = pathRef.current;
    setNav((n) => ({ back: here ? [...n.back, here] : n.back, fwd: [] }));
    void load(want);
  };
  const goBack = () => {
    const prev = nav.back[nav.back.length - 1];
    if (prev === undefined) return;
    setNav({ back: nav.back.slice(0, -1), fwd: [...nav.fwd, pathRef.current] });
    void load(prev);
  };
  const goForward = () => {
    const next = nav.fwd[nav.fwd.length - 1];
    if (next === undefined) return;
    setNav({ back: [...nav.back, pathRef.current], fwd: nav.fwd.slice(0, -1) });
    void load(next);
  };
  const goUp = () => { if (path !== "/") navigate(parentRemote(path)); };

  /** When each upload request started, so the very same request arriving twice (a doubled drop event) runs once. */
  const recentUploads = useRef(new Map<string, number>());
  const upload = async (paths: string[], to?: string) => {
    if (!ready || lockedRef.current || paths.length === 0) return;
    const session = sid.current, dir = to ?? pathRef.current;
    const key = `${session}\n${dir}\n${paths.join("\n")}`, now = Date.now();
    const seen = recentUploads.current.get(key);
    if (seen !== undefined && now - seen < 1500) return;
    recentUploads.current.set(key, now);
    const memo: ConflictMemo = {};
    for (const [i, local] of paths.entries()) {
      const name = getFileName(local);
      await runTransfer("up", name, (id, ow, merge) => sftpUpload(session, id, local, joinRemote(dir, name), ow, merge), { memo, remaining: paths.length - i - 1 });
    }
    if (session === sid.current && pathRef.current === dir) {
      const names = paths.map(getFileName);
      void load(dir, session).then(() => { if (session === sid.current && pathRef.current === dir) flashItems(names); });
    }
  };

  const chooseUploadFolder = async () => {
    try {
      const sel = await pickFiles({ multiple: true, directory: true, title: `Upload folders to ${path}` });
      await upload(typeof sel === "string" ? [sel] : Array.isArray(sel) ? sel : []);
    } catch (e) { toast.error(sftpErrorMessage(e)); }
  };

  const chooseUpload = async () => {
    try {
      const sel = await pickFiles({ multiple: true, directory: false, title: `Upload to ${path}` });
      await upload(typeof sel === "string" ? [sel] : Array.isArray(sel) ? sel : []);
    } catch (e) { toast.error(sftpErrorMessage(e)); }
  };

  /** Downloads: one file asks where to save it, one folder the folder to save it in, and several items go into one ZIP. */
  const download = async (items: RemoteEntry[], into?: string, source?: string) => {
    const list = items.filter((e) => e.kind !== "other");
    if (!ready || list.length === 0) return;
    const session = sid.current, dir = source ?? pathRef.current;
    try {
      if (into) {
        // Into this PC's open folder (the two-pane view): each item as itself, asking once per batch about names already there.
        const memo: ConflictMemo = {};
        for (const [i, entry] of list.entries()) {
          await runTransfer("down", entry.name, (id, ow, merge) => sftpDownload(session, id, joinRemote(dir, entry.name), joinLocal(into, entry.name), ow, merge), { memo, remaining: list.length - i - 1 });
        }
        setLocalTick((n) => n + 1);
        return;
      }
      if (list.length > 1) {
        const dest = await pickSave({ title: `Save ${list.length} items as a ZIP file`, defaultPath: zipDownloadName(dir, list.length), filters: [{ name: "ZIP archive", extensions: ["zip"] }] });
        if (!dest || lockedRef.current) return;
        const names = list.map((e) => e.name);
        await runTransfer("down", dest.split(/[\\/]/).pop() || "ZIP", (id, ow) => sftpDownloadZip(session, id, dir, names, dest, ow));
        return;
      }
      const [entry] = list;
      let local: string;
      if (entry.kind === "file") {
        const dest = await pickSave({ title: "Save file", defaultPath: entry.name });
        if (!dest || lockedRef.current) return;
        local = dest;
      } else {
        const folder = await pickFiles({ directory: true, multiple: false, title: `Save “${entry.name}” in…` });
        if (typeof folder !== "string" || lockedRef.current) return;
        local = joinPath(folder, entry.name);
      }
      await runTransfer("down", entry.name, (id, ow, merge) => sftpDownload(session, id, joinRemote(dir, entry.name), local, ow, merge), { memo: {}, remaining: 0 });
    } catch (e) { toast.error(sftpErrorMessage(e)); }
  };

  // What the server can compress / extract with, asked once per connection (the menu enables its items by it).
  const [tools, setTools] = useState<ArchiveTools | null>(null);
  useEffect(() => {
    if (phase !== "ready" || link !== "ok") return;
    let dead = false;
    sftpArchiveTools(sid.current).then((t) => { if (!dead) setTools(t); }).catch(() => { if (!dead) setTools({ zip: false, unzip: false, tar: false }); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, link]);

  /** Compresses items of the open folder into a new archive there (zip, or tar.gz when the name says so or zip is missing). */
  const compress = async (items: RemoteEntry[], typed: string) => {
    const dir = pathRef.current, session = sid.current;
    const { name, format } = archiveTarget(typed);
    const names = items.map((e) => e.name);
    await runTransfer("zip", name, (id, ow) => sftpCompress(session, id, dir, names, name, format, ow).then(() => 0));
    if (session === sid.current && pathRef.current === dir) void load(dir, session);
  };
  /** Extracts an archive here (files already there are kept) or into a folder named after it. */
  const extract = async (e: RemoteEntry, into: "here" | "folder") => {
    const dir = pathRef.current, session = sid.current, archive = joinRemote(dir, e.name);
    const dest = into === "here" ? dir : joinRemote(dir, archiveStem(e.name));
    await runTransfer("unzip", e.name, (id, _ow, merge) => sftpExtract(session, id, archive, dest, into === "here" ? "skip" : merge).then(() => 0));
    if (session === sid.current && pathRef.current === dir) void load(dir, session);
  };

  /** A folder opens in the list; a file opens in the viewer (pictures shown, text edited); anything else is downloaded. */
  const openEntry = (e: RemoteEntry) => {
    if (e.kind === "dir") navigate(joinRemote(path, e.name));
    else if (e.kind === "file") { if (getFilesPrefs().openAction === "download") void download([e]); else setViewing({ entry: e, dir: path }); }
    else void download([e]);
  };

  // Right-click: a row not in the selection becomes the selection first, like a file manager does.
  const openMenu = (entry: RemoteEntry | null, x: number, y: number) => {
    if (entry && !selected.has(entry.name)) select(entry.name, "single");
    setMenu({ x, y, entry });
  };

  // ── changing things on the server ────────────────────────────────────────────

  // One change at a time: a second click or key press while one is running must not run it again.
  const acting = useRef(false);
  const act = async (job: () => Promise<void>, done?: string, doing = "Working on the server…") => {
    if (acting.current) return;
    acting.current = true;
    setWorking(doing); // shown in the status bar and on the refresh button until it is over, listing reloaded
    try { await job(); if (done) toast.success(done); await load(pathRef.current); }
    catch (e) {
      const m = sftpErrorMessage(e);
      if (isConnectionError(m)) { toast.error("The connection to the server was lost. Reconnecting\u2026 Run that again once it is back."); reconnectRef.current(); }
      else toast.error(m);
    }
    finally { acting.current = false; setWorking(""); }
  };

  const makeFolder = (name: string) => { setPrompt(null); void act(() => sftpMkdir(sid.current, joinRemote(path, name))); };
  const renameEntry = (e: RemoteEntry, name: string) => {
    setPrompt(null);
    if (name !== e.name && entries.some((x) => x.name === name)) { toast.error(`A file or folder named \u201c${name}\u201d already exists here.`); return; }
    void act(() => sftpRename(sid.current, joinRemote(path, e.name), joinRemote(path, name)));
  };
  const makeFile = (name: string) => {
    setPrompt(null);
    if (entries.some((e) => e.name === name)) { toast.error(`A file or folder named \u201c${name}\u201d already exists here.`); return; }
    void act(async () => {
      await sftpWrite(sid.current, joinRemote(path, name), "", null, false);
      setViewing({ entry: { name, kind: "file", link: false, size: 0, mtime: null, mode: null }, dir: path });
    });
  };
  const changeMode = (e: RemoteEntry, mode: number) => {
    setPrompt(null); void act(() => sftpChmod(sid.current, joinRemote(path, e.name), mode), `Permissions updated for \u201c${e.name}\u201d`);
  };
  const osFiles = () => clipboardFiles().then((f) => f ?? []).catch(() => [] as string[]);
  const askMoveConflict = (name: string, many: boolean) => new Promise<MoveChoice>((resolve) => { applyAll.current = false; setMoveConflict({ name, many, answer: resolve }); });
  /** Moves items into `dest`. A taken name asks: replace it (the old one goes to the Trash), keep both, or skip; "for all" remembers it. */
  const moveTo = (names: string[], from: string, dest: string) => act(async () => {
    let remembered: MoveChoice["choice"] | null = null;
    for (let i = 0; i < names.length; i++) {
      const n = names[i], src = joinRemote(from, n), dst = joinRemote(dest, n);
      let policy: "fail" | "replace" | "keep_both" = "fail";
      for (;;) {
        try { await sftpMove(sid.current, src, dst, policy, getFilesPrefs().useTrash); break; }
        catch (e) {
          if (sftpErrorMessage(e) !== SFTP_EXISTS) throw e;
          const c: MoveChoice = remembered ? { choice: remembered, all: true } : await askMoveConflict(n, names.length - i > 1);
          if (c.all) remembered = c.choice;
          if (c.choice === "skip") break;
          policy = c.choice;
        }
      }
    }
  }, `Moved ${names.length === 1 ? `\u201c${names[0]}\u201d` : `${names.length} items`}`, `Moving ${names.length === 1 ? `“${names[0]}”` : `${names.length} items`}…`).then(() => { if (getFilesPrefs().useTrash) void refreshTrash(); }); // a replaced item went to the Trash
  /** Copies items into `dest` on the server (`from` may be `dest` itself: the copy then gets a free name, `a (2).txt`). */
  const copyTo = (names: string[], from: string, dest: string) => act(async () => {
    let remembered: MoveChoice["choice"] | null = null;
    for (let i = 0; i < names.length; i++) {
      const n = names[i], src = joinRemote(from, n), dst = joinRemote(dest, n);
      let policy: "fail" | "replace" | "keep_both" = from === dest ? "keep_both" : "fail";
      for (;;) {
        try { await sftpCopy(sid.current, src, dst, policy, getFilesPrefs().useTrash); break; }
        catch (e) {
          if (sftpErrorMessage(e) !== SFTP_EXISTS) throw e;
          const c: MoveChoice = remembered ? { choice: remembered, all: true } : await askMoveConflict(n, names.length - i > 1);
          if (c.all) remembered = c.choice;
          if (c.choice === "skip") break;
          policy = c.choice;
        }
      }
    }
  }, `Copied ${names.length === 1 ? `\u201c${names[0]}\u201d` : `${names.length} items`}`, `Copying ${names.length === 1 ? `“${names[0]}”` : `${names.length} items`}…`).then(() => { if (getFilesPrefs().useTrash) void refreshTrash(); });
  /** Cut marks items for moving; paste (in another folder) moves them there. Copy marks them; paste puts a copy there. */
  const mark = async (list: RemoteEntry[], mode: "cut" | "copy") => {
    if (!list.length) return;
    setClip({ dir: pathRef.current, names: list.map((e) => e.name), mode, osSig: (await osFiles()).join("\n") });
  };
  const cut = (list: RemoteEntry[]) => mark(list, "cut");
  const copyItems = (list: RemoteEntry[]) => mark(list, "copy");
  /** Paste: files copied in the system's file explorer are uploaded into `dest`; otherwise items cut here are moved into it. */
  const paste = async (dest: string, pasted: File[] = []) => {
    const os = await osFiles();
    if (lockedRef.current) return;
    if (os.length && os.join("\n") !== clip?.osSig) { void upload(os, dest); return; }
    if (clip?.mode === "copy") {
      // A copy stays marked, so it can be pasted into several folders.
      const c = clip;
      void copyTo(c.names, c.dir, dest).then(() => { if (pathRef.current === dest) void load(dest).then(() => flashItems(c.names)); });
      return;
    }
    if (clip && clip.dir !== dest) {
      const c = clip; setClip(null);
      void moveTo(c.names, c.dir, dest).then(() => { if (pathRef.current === dest) flashItems(c.names); });
      return;
    }
    // Something with no file on disk (a screenshot, an image copied from a page): saved to a temp file, then uploaded.
    if (!clip && pasted.length) {
      try {
        const paths: string[] = [];
        for (const f of pasted) paths.push(await clipboardStash(pastedName(f), await fileAsBase64(f)));
        if (!lockedRef.current) void upload(paths, dest);
      } catch (e) { toast.error(typeof e === "string" ? e : "Couldn't paste that."); }
      return;
    }
    toast.info(clip ? "Those items are already in this folder." : "Nothing to paste. Copy or cut items here first, or copy files in File Explorer.");
  };
  /** "Sync to server": compare this PC's folder with the open one, then ask before uploading what is new or changed. */
  const startSync = async (localDir: string) => {
    const to = pathRef.current, session = sid.current;
    try {
      setWorking("Comparing the folders…");
      const plan = await planSync(localDir, to, { includeHidden: showHidden, listRemote: remoteLister(session) });
      if (session !== sid.current) return;
      if (!plan.items.length) { toast.success(`Already in sync: nothing new or changed in ${localDir}.`); return; }
      setSyncPlan({ ...plan, from: localDir, to });
    } catch (e) { toast.error(sftpErrorMessage(e)); }
    finally { setWorking(""); }
  };
  const runSync = async (plan: SyncPlan & { to: string }) => {
    setSyncPlan(null);
    const session = sid.current;
    const uploaded: string[] = [];
    for (const it of plan.items) {
      if (session !== sid.current || lockedRef.current) return;
      const ok = await runTransfer("up", it.rel, (id) => sftpUpload(session, id, it.local, it.remote, it.kind === "changed-file", it.kind === "new-dir" ? "skip" : undefined))
        .then(() => true, () => false);
      if (ok && !it.rel.includes("/")) uploaded.push(it.rel);
    }
    if (session === sid.current && pathRef.current === plan.to) void load(plan.to, session).then(() => flashItems(uploaded));
  };

  // Ctrl+V: the web view hands over what was copied (images and files). A key handler can't see it, so this is a paste event.
  const onPasteEvent = (e: React.ClipboardEvent) => {
    if (viewing) return;
    if ((e.target as HTMLElement).closest('input, textarea, [contenteditable="true"], [role="dialog"], [role="alertdialog"]')) return;
    e.preventDefault();
    void paste(pathRef.current, Array.from(e.clipboardData?.files ?? []));
  };

  const onDragStart = (e: DragStartEvent) => {
    const name = (e.active.data.current as EntryDrag).name;
    const a = e.activatorEvent as PointerEvent | undefined;
    copyKey.current = !!(a && (a.ctrlKey || a.altKey)); setDragCopy(copyKey.current);
    if (selected.has(name)) setDragNames(picked.map((x) => x.name));
    else { select(name, "single"); setDragNames([name]); }
  };
  const onDragEnd = (e: DragEndEvent) => {
    const names = dragNames;
    const copying = copyKey.current;
    setDragNames(null);
    setDragCopy(false);
    // Dropped on this PC's pane (two-pane view): downloaded into its open folder, or into the folder row it is over.
    const local = names && document.elementsFromPoint?.(lastPointer.current.x, lastPointer.current.y).find((n) => n.closest("[data-local-pane]"));
    if (names && local) {
      const pane = local.closest<HTMLElement>("[data-local-pane]")!;
      const row = local.closest<HTMLElement>("[data-local-kind='dir']");
      const base = pane.dataset.localDir ?? "";
      const into = base ? (row?.dataset.localName ? joinLocal(base, row.dataset.localName) : base) : "";
      if (into) { void download(shown.filter((x) => names.includes(x.name)), into); return; }
    }
    const dest = (e.over?.data.current as EntryDrop | undefined)?.dest;
    if (!names || !dest || dest === pathRef.current) return;
    const movable = names.filter((n) => joinRemote(pathRef.current, n) !== dest);
    if (!movable.length) return;
    // Ctrl (Option on a Mac) held when you let go copies instead of moving, like VS Code's explorer.
    if (copying) void copyTo(movable, pathRef.current, dest).then(() => { void load(pathRef.current); });
    else void moveTo(movable, pathRef.current, dest);
  };

  /**
   * Delete: moves the items to the server's Trash (no question: they can be restored), or, with that setting off,
   * deletes them for good after asking.
   */
  const askDelete = (list: RemoteEntry[]) => {
    if (getFilesPrefs().useTrash) trashEntries(list);
    else askDeleteForever(list);
  };
  /** Delete permanently (Shift+Delete, or the menu): asks first, unless the setting says not to. */
  const askDeleteForever = (list: RemoteEntry[]) => { if (getFilesPrefs().confirmDelete) setDeleting(list); else removeEntries(list); };

  const label = (list: RemoteEntry[]) => (list.length === 1 ? `\u201c${list[0].name}\u201d` : `${list.length} items`);
  const refreshTrash = () => {
    setTrashTick((n) => n + 1); // an open Trash sheet reloads its list too
    return sftpTrashList(sid.current).then((l) => setTrashCount(l.length)).catch(() => { toast.warning("Couldn't check the trash. Try again.", { id: "sftp-trash-failed" }); });
  };
  const trashEntries = (list: RemoteEntry[]) => {
    if (acting.current) return;
    setPendingDel(new Set(list.map((e) => e.name)));
    void act(async () => {
      for (const e of list) {
        try { await sftpTrash(sid.current, joinRemote(path, e.name)); }
        catch (err) {
          if (sftpErrorMessage(err) === SFTP_TRASH_FAILED) throw new Error(`This server couldn't move ${label([e])} to the Trash. Use Delete permanently instead.`);
          throw err;
        }
      }
    }, `Moved ${label(list)} to the Trash`, `Moving ${label(list)} to the Trash…`).then(() => { setPendingDel(new Set()); void refreshTrash(); });
  };
  const removeEntries = (list: RemoteEntry[]) => {
    setDeleting(null);
    if (acting.current) return;
    setPendingDel(new Set(list.map((e) => e.name)));
    void act(async () => { for (const e of list) await sftpRemove(sid.current, joinRemote(path, e.name)); }, `Deleted ${label(list)} permanently`, `Deleting ${label(list)}…`)
      .then(() => setPendingDel(new Set()));
  };

  const dropping = useDropTarget({ id: `remote-files-${target.path}-${target.auth}`, element: () => rootEl.current, enabled: ready && active && !locked, onDrop: (p) => void upload(p) });

  const onKey = (e: React.KeyboardEvent) => {
    // These are the file list's shortcuts. With a file open over the list they are the editor's keys: Monaco types
    // into a plain div, so Enter, paste or Delete must not reach the (still selected) file.
    if (viewing) return;
    if ((e.target as HTMLElement).closest('input, textarea, [contenteditable="true"], [role="dialog"], [role="alertdialog"]')) return;
    if (e.key === "Delete" && picked.length) { e.preventDefault(); if (e.shiftKey) askDeleteForever(picked); else askDelete(picked); }
    else if (e.altKey && e.key === "Enter" && picked.length) { e.preventDefault(); setPrompt({ kind: "props", items: picked.map((x) => ({ path: joinRemote(pathRef.current, x.name), entry: x })) }); }
    else if (e.key === "F2" && picked.length === 1) { e.preventDefault(); setPrompt({ kind: "rename", entry: picked[0] }); }
    else if (e.key === "Enter" && picked.length === 1) { e.preventDefault(); openEntry(picked[0]); }
    else if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); goBack(); }
    else if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); goForward(); }
    else if (e.key === "Backspace" || (e.altKey && e.key === "ArrowUp")) { e.preventDefault(); goUp(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "x" && picked.length) { e.preventDefault(); cut(picked); }
    else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "c" && picked.length) { e.preventDefault(); void copyItems(picked); }
    else if (moveCursor(e)) e.preventDefault();
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") { e.preventDefault(); setSelected(new Set(shown.map((x) => x.name))); }
  };

  // Why nothing is listed: an empty folder, only dot files that are hidden, or a filter that matches nothing.
  const emptyText = entries.length === 0 ? "This folder is empty."
    : !showHidden && entries.every((e) => e.name.startsWith(".")) && !filter.trim()
      ? "Only hidden (dot) files here. Use the eye button to show them."
      : "Nothing matches the filter.";
  const count = entries.length;
  const status = !ready ? "" : working ? working : loading ? "Loading…"
    : `${count} item${count === 1 ? "" : "s"}${picked.length ? ` · ${picked.length} selected` : ""}${clip ? ` · ${clip.names.length} ${clip.mode === "copy" ? "copied" : "cut"}` : ""}`;

  const running = transfers.filter((t) => t.state === "running").length;
  const curtainNote = replace || moveConflict ? "A transfer is waiting for your answer. Unlock to give it."
    : running ? `${running === 1 ? "A transfer is" : `${running} transfers are`} still running.`
    : "Your server connection is still open.";

  return (
    <>
      <LockCurtain locked={locked} note={curtainNote}
                   onUnlock={onUnlock ?? (() => void useVaultStore.getState().ensureUnlocked())}>
      <div ref={rootEl} className="relative flex flex-col h-full min-h-0 bg-[var(--color-bg)] outline-none" tabIndex={-1}
           data-remote-drop="" data-testid="remote-files" aria-label={`Files on ${title}`} onKeyDown={onKey} onPaste={onPasteEvent}>
            {phase === "connecting" && (
              <div className="flex flex-col flex-1 min-h-0">
                <div className="px-3 py-2 border-b border-[var(--color-border)]"><ConnectingNote server={target.title} /></div>
                <RemoteListSkeleton view={view === "grid" ? "grid" : "list"} size={gridSize} />
              </div>
            )}
            {phase === "failed" && <ConnectFailed failure={failure} onRetry={(trust) => void connect(trust)} />}
            {ready && (
              <div className="flex flex-1 min-h-0">
              {dual && (
                <div className="flex w-[42%] min-w-[16rem] max-w-[40rem] shrink-0 flex-col border-r border-[var(--color-border)]">
                  <LocalPane showHidden={showHidden} sort={sort} refreshKey={localTick}
                             onUpload={(paths) => void upload(paths)}
                             onDropUpload={(paths, folder) => {
                               const f = folder ? shown.find((e) => e.name === folder && e.kind === "dir") : undefined;
                               void upload(paths, f ? joinRemote(pathRef.current, f.name) : undefined);
                             }}
                             canDownload={pickedFiles.length > 0} onDownloadHere={(d) => void download(pickedFiles, d)}
                             onSync={(d) => void startSync(d)} />
                </div>
              )}
              <div className="flex flex-col flex-1 min-w-0 min-h-0" data-remote-side="">
              <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragNames(null)}>
                <ConnectionBanner link={link} onReconnect={() => void reconnect()} />
                {!locked && searchOpen && <RemoteSearch id={sid.current} path={path} hidden={showHidden} close={()=>searchFiles(false)} pick={({dir,entry})=>{
                  searchFiles(false); setFilter("");
                  if(entry.kind==="dir") navigate(joinRemote(dir,entry.name));
                  else { if(dir!==path) navigate(dir); setViewing({entry,dir}); }
                }}/>}
                <RemotePathBar count={transfers.length} onTransfers={()=>showCenter(v=>v+1)} onSearch={()=>searchFiles(true)} nav={nav} path={path} loading={loading || !!working} editingPath={editingPath} onEditingPath={setEditingPath}
                               onBack={goBack} onForward={goForward} onUp={goUp} onRefresh={() => void load(path)} onNavigate={navigate}
                               filter={filter} onFilter={setFilter} onFilterEscape={() => rootEl.current?.focus()}
                               showTrash={showTrash} onToggleTrash={() => setShowTrash((v) => !v)} trashCount={trashCount} />

                <RemoteActionsToolbar picked={picked} pickedFiles={pickedFiles} trashOn={trashOn} showHidden={showHidden} view={view}
                                      onUpload={() => void chooseUpload()} onUploadFolder={() => void chooseUploadFolder()}
                                      onDownload={() => void download(pickedFiles)}
                                      onNewFolder={() => setPrompt({ kind: "folder" })} onNewFile={() => setPrompt({ kind: "file" })}
                                      onCut={() => void cut(picked)} onCopy={() => void copyItems(picked)} onPaste={() => void paste(path)}
                                      onRename={() => setPrompt({ kind: "rename", entry: picked[0] })}
                                      onPermissions={() => setPrompt({ kind: "perms", entry: picked[0] })}
                                      onDelete={() => askDelete(picked)} onToggleHidden={() => setShowHidden((v) => !v)}
                                      onView={setView} onPopOut={onPopOut} dual={dual} tree={tree} onToggleTree={() => setTree(!tree)} onToggleDual={() => setDual(!dual)}
                                      onOpenTerminal={onOpenTerminal && (() => onOpenTerminal({ path: target.path, auth: target.auth, title }))} />

                {/* While an action runs the list is dimmed (still scrollable); a second action is ignored until it ends. */}
                <div className="flex flex-1 min-w-0 min-h-0">
                {tree && ready && <RemoteTree session={sid.current} current={path} here={here} showHidden={showHidden} onNavigate={navigate} />}
                <div className={`flex flex-col flex-1 min-w-0 min-h-0 transition-opacity duration-150 ${working && !pendingDel.size ? "opacity-55" : ""}`} aria-busy={!!working} data-testid="remote-list">
                {showSkeleton ? <RemoteListSkeleton view={view === "grid" ? "grid" : "list"} size={gridSize} /> : view === "grid" ? (
                  <RemoteFileGrid entries={shown} dir={path} selected={selected} sort={sort} onSort={sortBy} size={gridSize} onSize={setGridSize} onOpen={openEntry} onMenu={openMenu} onMarquee={marquee} dragNames={dragNames} pending={pendingDel} flash={flash}
                                  onSelect={(n, m) => (n === "" ? setSelected(new Set()) : select(n, m))} empty={emptyText} />
                ) : (
                  <RemoteFileTable entries={shown} dir={path} selected={selected} sort={sort} onSort={sortBy} onSelect={select} onSelectAll={(all) => setSelected(all ? new Set(shown.map((x) => x.name)) : new Set())} parent={path !== "/" ? (path.replace(/\/[^/]*\/?$/, "") || "/") : null} onUp={goUp} onOpen={openEntry} onMenu={openMenu} onMarquee={marquee} dragNames={dragNames} pending={pendingDel} flash={flash}
                                   empty={emptyText} />
                )}
                </div>
                </div>
                <DragOverlay dropAnimation={null}>
                  {dragNames && (
                    <div className="relative">
                      {dragNames.length > 1 && <span aria-hidden className="absolute inset-0 translate-x-1 translate-y-1 rounded-md border border-[var(--color-border)] bg-[var(--color-bg-tertiary)]" />}
                      <div className="relative px-2.5 py-1.5 rounded-md text-sm shadow-lg border border-[var(--color-border)] bg-[var(--color-bg-secondary)] text-[var(--color-text)] whitespace-nowrap">
                        {dragCopy ? "Copy " : ""}{dragNames.length === 1 ? dragNames[0] : `${dragNames.length} items`}
                      </div>
                    </div>
                  )}
                </DragOverlay>
              </DndContext>
              </div>
              </div>
            )}
            <RemoteTransfers reveal={center} items={transfers}
                             onCancel={(id) => void sftpCancel(id)}
                             onClear={clearFinished} />
            {showTrash && <RemoteTrashSheet session={sid.current} server={title} onClose={() => setShowTrash(false)} onChanged={() => void load(pathRef.current)} onCount={setTrashCount} refreshKey={trashTick} />}
            {viewing && (
              <RemoteFileViewer locked={locked} session={sid.current} path={joinRemote(viewing.dir, viewing.entry.name)} name={viewing.entry.name}
                                onClose={() => setViewing(null)} onDownload={() => void download([viewing.entry], undefined, viewing.dir)}
                                siblings={viewing.dir === path ? shown.filter((e) => e.kind === "file").map((e) => e.name) : undefined}
                                onNavigate={(n) => { const e = shown.find((x) => x.name === n); if (e) setViewing({ entry: e, dir: viewing.dir }); }}
                                onSaved={() => void load(pathRef.current)} />
            )}
            {dropping && <DropHighlight icon={<Upload size={16} />}>Drop files or folders to upload to {path}</DropHighlight>}
        <div className="rf-gutter shrink-0 flex items-center h-7 border-t border-[var(--color-border)] text-xs text-[var(--color-text-muted)]" role="status">
          {(working || loading) && <Loader2 size={12} className="animate-spin mr-1.5 shrink-0" aria-hidden />}
          {status || `Files on ${title}`}
        </div>
      </div>
      </LockCurtain>

      {!locked && <>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={remoteMenuItems(menu.entry, {
        path, selected, picked, trashOn, chooseUpload, chooseUploadFolder, setPrompt, paste, load, copy: copyText, setShowTrash, openEntry, download, cut, copyItems,
        askDelete, askDeleteForever, showProperties: (items) => setPrompt({ kind: "props", items }),
        tools, compress: (list) => setPrompt({ kind: "compress", items: list }), extractHere: (e) => void extract(e, "here"), extractToFolder: (e) => void extract(e, "folder"),
      })} onClose={() => setMenu(null)} label={menu.entry ? `Actions for ${menu.entry.name}` : "Folder actions"} />}
      {prompt?.kind === "folder" && (
        <NameDialog title="New folder" label="Folder name" initial="" confirm="Create" onSubmit={makeFolder} onClose={() => setPrompt(null)} />
      )}
      {prompt?.kind === "file" && (
        <NameDialog title="New file" label="File name" initial="" confirm="Create" onSubmit={makeFile} onClose={() => setPrompt(null)} />
      )}
      {prompt?.kind === "compress" && (
        <NameDialog title="Compress" label="Archive name" initial={defaultArchiveName(prompt.items.map((e) => e.name), tools && !tools.zip && tools.tar ? "tar.gz" : "zip")}
                    confirm="Compress" onSubmit={(n) => { const items = prompt.items; setPrompt(null); void compress(items, n); }} onClose={() => setPrompt(null)} />
      )}
      {prompt?.kind === "props" && (
        <PropertiesDialog sid={sid.current} items={prompt.items} onClose={() => setPrompt(null)}
                          onPermissions={(entry) => setPrompt({ kind: "perms", entry })} />
      )}
      {prompt?.kind === "perms" && (
        <PermissionsDialog name={prompt.entry.name} mode={prompt.entry.mode} onApply={(m) => changeMode(prompt.entry, m)} onClose={() => setPrompt(null)} />
      )}
      {prompt?.kind === "rename" && (
        <NameDialog title="Rename" label="New name" initial={prompt.entry.name} confirm="Rename"
                    onSubmit={(n) => renameEntry(prompt.entry, n)} onClose={() => setPrompt(null)} />
      )}
      {deleting && (
        <ConfirmDialog title={deleteTitle(deleting)} message={deleteMessage(deleting, title)}
                       detail={`Location: ${path}`} icon="danger" danger confirmLabel="Delete permanently"
                       onConfirm={() => removeEntries(deleting)} onCancel={() => setDeleting(null)} />
      )}
      {syncPlan && (
        <ConfirmDialog title="Sync to server?"
                       message={`Upload ${syncPlan.items.length === 1 ? "1 item" : `${syncPlan.items.length} items`} (${formatBytes(syncPlan.bytes)}) from ${syncPlan.from} to ${syncPlan.to}. Nothing on the server is deleted.${syncPlan.same ? ` ${syncPlan.same} unchanged ${syncPlan.same === 1 ? "file is" : "files are"} skipped.` : ""}${syncPlan.truncated ? " The folder is very large: only the first 5,000 files were compared." : ""}`}
                       detail={syncPlan.items.slice(0, 40).map((i) => `${i.kind === "changed-file" ? "Changed" : "New"}: ${i.rel}${i.kind === "new-dir" ? "/" : ""}`).join("\n") + (syncPlan.items.length > 40 ? `\n…and ${syncPlan.items.length - 40} more` : "")}
                       confirmLabel="Upload" onConfirm={() => void runSync(syncPlan)} onCancel={() => setSyncPlan(null)} />
      )}
      {replace && <ReplaceDialog replace={replace} onDone={() => setReplace(null)} />}
      {moveConflict && <MoveConflictDialog moveConflict={moveConflict} applyAll={applyAll} onDone={() => setMoveConflict(null)} />}
      </>}
    </>
  );
}
