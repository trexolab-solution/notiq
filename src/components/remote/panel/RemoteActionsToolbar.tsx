import { ClipboardPaste, Copy, Download, Eye, EyeOff, FilePlus, FileX, FolderPlus, FolderUp, Pencil, PanelLeft, Scissors, ShieldCheck, SquareArrowOutUpRight, SquareTerminal, Trash2, Upload, Columns2 } from "lucide-react";
import { RowIconButton } from "../../vault/ListEditor";
import { ViewSwitcher } from "../ViewSwitcher";
import type { FilesView } from "../../../lib/filesPrefs";
import type { RemoteEntry } from "../../../lib/sftp";

/** The "File actions" toolbar: upload / download, new, cut / paste, rename / permissions / delete, and view options. */
export function RemoteActionsToolbar({
  picked, pickedFiles, trashOn, showHidden, view, onUpload, onUploadFolder, onDownload, onNewFolder, onNewFile,
  onCut, onCopy, onPaste, onRename, onPermissions, onDelete, onToggleHidden, onView, onPopOut, onOpenTerminal, dual, onToggleDual, tree, onToggleTree,
}: {
  picked: RemoteEntry[];
  pickedFiles: RemoteEntry[];
  trashOn: boolean;
  showHidden: boolean;
  view: FilesView;
  onUpload: () => void;
  onUploadFolder: () => void;
  onDownload: () => void;
  onNewFolder: () => void;
  onNewFile: () => void;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onRename: () => void;
  onPermissions: () => void;
  onDelete: () => void;
  onToggleHidden: () => void;
  onView: (v: FilesView) => void;
  onPopOut?: () => void;
  onOpenTerminal?: () => void;
  /** This PC beside the server (two panes). */
  dual?: boolean;
  onToggleDual?: () => void;
  /** The folder tree beside the list. */
  tree?: boolean;
  onToggleTree?: () => void;
}) {
  return (
    <div className="rf-gutter flex flex-wrap items-center gap-0.5 py-1.5 border-b border-[var(--color-border)]" role="toolbar" aria-label="File actions">
      <RowIconButton label="Upload" tooltip="Upload files (or drag and drop them here)" icon={<Upload size={15} />} onClick={onUpload} />
      <RowIconButton label="Upload folder" tooltip="Upload a folder (or drag one here)" icon={<FolderUp size={15} />} onClick={onUploadFolder} />
      <RowIconButton label="Download" tooltip={pickedFiles.length > 1 ? `Download ${pickedFiles.length} items` : "Download (files and folders)"} icon={<Download size={15} />}
                     disabled={pickedFiles.length === 0} onClick={onDownload} />
      <span className="w-px h-5 mx-1.5 bg-[var(--color-border)]" aria-hidden />
      <RowIconButton label="New folder" icon={<FolderPlus size={15} />} onClick={onNewFolder} />
      <RowIconButton label="New file" icon={<FilePlus size={15} />} onClick={onNewFile} />
      <span className="w-px h-5 mx-1.5 bg-[var(--color-border)]" aria-hidden />
      <RowIconButton label="Cut" tooltip="Cut (Ctrl+X): then open a folder and paste" icon={<Scissors size={15} />} disabled={picked.length === 0} onClick={onCut} />
      <RowIconButton label="Copy" tooltip="Copy (Ctrl+C): then open a folder and paste" icon={<Copy size={15} />} disabled={picked.length === 0} onClick={onCopy} />
      <RowIconButton label="Paste" tooltip="Paste (Ctrl+V): uploads files copied in File Explorer, copies the items you copied, or moves the items you cut"
                     icon={<ClipboardPaste size={15} />} onClick={onPaste} />
      <span className="w-px h-5 mx-1.5 bg-[var(--color-border)]" aria-hidden />
      <RowIconButton label="Rename" tooltip="Rename (F2)" icon={<Pencil size={15} />} disabled={picked.length !== 1} onClick={onRename} />
      <RowIconButton label="Permissions" icon={<ShieldCheck size={15} />} disabled={picked.length !== 1} onClick={onPermissions} />
      <RowIconButton label="Delete" tooltip={trashOn ? "Move to Trash (Del)" : "Delete permanently (Del)"} icon={trashOn ? <Trash2 size={15} /> : <FileX size={15} />} danger disabled={picked.length === 0} onClick={onDelete} />
      {/* Takes only the room that is left, so a narrow pane trims the hint instead of pushing buttons off its edge. */}
      <span className="flex-1 min-w-0 mr-2 text-right text-xs text-[var(--color-text-muted)]" aria-hidden>
        <span className="hidden lg:block truncate"><Upload size={12} className="inline mr-1.5 align-[-1px]" />Drag files or folders here to upload</span>
      </span>
      {/* The view options stay together, on the right, also when they wrap to a second line. */}
      <div className="flex items-center gap-0.5 ml-auto">
        <span className="w-px h-5 mx-1.5 bg-[var(--color-border)]" aria-hidden />
        {/* The way to the same server's shell sits apart from the file actions and the view options. */}
        {onOpenTerminal && <>
          <RowIconButton label="Open SSH terminal" tooltip="Open this server in the terminal" icon={<SquareTerminal size={15} />} onClick={onOpenTerminal} />
          <span className="w-px h-5 mx-1.5 bg-[var(--color-border)]" aria-hidden />
        </>}
        <RowIconButton label={showHidden ? "Hide dot files" : "Show dot files"} icon={showHidden ? <Eye size={15} /> : <EyeOff size={15} />}
                       pressed={showHidden} onClick={onToggleHidden} />
        {onToggleTree && <RowIconButton label={tree ? "Hide folders" : "Show folders"} tooltip={tree ? "Hide the folder tree" : "Folder tree: open folders and drop items on them"}
                                        icon={<PanelLeft size={15} />} pressed={!!tree} onClick={onToggleTree} />}
        {onToggleDual && <RowIconButton label={dual ? "Hide this PC" : "Show this PC beside the server"} tooltip={dual ? "Hide this PC" : "This PC beside the server: upload, download and sync between them"}
                                        icon={<Columns2 size={15} />} pressed={!!dual} onClick={onToggleDual} />}
        <ViewSwitcher view={view} onView={onView} />
        {onPopOut && <RowIconButton label="Open in new window" icon={<SquareArrowOutUpRight size={15} />} onClick={onPopOut} />}
      </div>
    </div>
  );
}
