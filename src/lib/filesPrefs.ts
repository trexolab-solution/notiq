/**
 * Preferences of the remote file manager (Settings → Vault → File manager). Per-device, kept in localStorage as
 * one JSON object, so the tab and the file manager window (same origin) read the same values. They are read
 * when a file manager opens; a change applies to file managers opened afterwards.
 */

export type FilesSortKey = "name" | "size" | "mtime";
export type FilesOpenAction = "open" | "download";
export type FilesView = "list" | "grid";
export type GridSize = "xsmall" | "small" | "medium" | "large" | "xlarge";
/** Every grid size, smallest first. */
export const GRID_SIZES: readonly GridSize[] = ["xsmall", "small", "medium", "large", "xlarge"];

/** Width in px of one grid item at each size. */
export const GRID_ITEM_PX: Record<GridSize, number> = { xsmall: 68, small: 88, medium: 124, large: 172, xlarge: 232 };

export interface FilesPrefs {
  /** Show dot files when a folder is listed. */
  showHidden: boolean;
  /** The folder as a list (rows with details) or as a grid of icons, and the grid item size. */
  view: FilesView;
  gridSize: GridSize;
  sortKey: FilesSortKey;
  sortDesc: boolean;
  /** What double-click (and Enter) does on a file: open it in the viewer, or download it. */
  openAction: FilesOpenAction;
  /** Deleting moves items to the server's Trash (restorable); off deletes them for good at once. */
  useTrash: boolean;
  /** Ask before deleting for good. */
  confirmDelete: boolean;
  /** The text editor: wrap long lines, and its font size. */
  editorWrap: boolean;
  editorFontSize: number;
  /** This PC's folders beside the server's (two panes). */
  dualPane: boolean;
}

export const DEFAULT_FILES_PREFS: FilesPrefs = {
  showHidden: false, view: "list", gridSize: "medium", sortKey: "name", sortDesc: false, openAction: "open", useTrash: true, confirmDelete: true, editorWrap: true, editorFontSize: 13, dualPane: false,
};

export const EDITOR_FONT_MIN = 10;
export const EDITOR_FONT_MAX = 24;

const KEY = "pref:filesPrefs";

/** Anything unreadable or out of range falls back to the default for that field. */
export function sanitizeFilesPrefs(raw: unknown): FilesPrefs {
  const d = DEFAULT_FILES_PREFS;
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const bool = (v: unknown, def: boolean) => (typeof v === "boolean" ? v : def);
  const size = typeof o.editorFontSize === "number" && Number.isFinite(o.editorFontSize)
    ? Math.min(EDITOR_FONT_MAX, Math.max(EDITOR_FONT_MIN, Math.round(o.editorFontSize))) : d.editorFontSize;
  return {
    showHidden: bool(o.showHidden, d.showHidden),
    view: o.view === "grid" ? "grid" : "list",
    gridSize: GRID_SIZES.includes(o.gridSize as GridSize) ? (o.gridSize as GridSize) : "medium",
    sortKey: o.sortKey === "size" || o.sortKey === "mtime" || o.sortKey === "name" ? o.sortKey : d.sortKey,
    sortDesc: bool(o.sortDesc, d.sortDesc),
    openAction: o.openAction === "download" ? "download" : "open",
    useTrash: bool(o.useTrash, d.useTrash),
    confirmDelete: bool(o.confirmDelete, d.confirmDelete),
    editorWrap: bool(o.editorWrap, d.editorWrap),
    editorFontSize: size,
    dualPane: bool(o.dualPane, d.dualPane),
  };
}

export function getFilesPrefs(): FilesPrefs {
  try {
    const t = localStorage.getItem(KEY);
    return sanitizeFilesPrefs(t ? JSON.parse(t) : null);
  } catch { return { ...DEFAULT_FILES_PREFS }; }
}

/** Changes some of the preferences; the rest stay. Returns the new full set. */
export function setFilesPrefs(patch: Partial<FilesPrefs>): FilesPrefs {
  const next = sanitizeFilesPrefs({ ...getFilesPrefs(), ...patch });
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  return next;
}
