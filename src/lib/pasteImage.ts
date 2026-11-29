/** Clipboard / Blob / naming helpers for the paste-image feature. */

import type * as monaco from "monaco-editor";
import { useAppStore } from "../store";
import { writeAssetNextToNote, writeTempImage } from "./attachments";
import { attachmentLimitError, vaultAttachmentsUsed } from "./attachmentLimits";
import { resolveVaultDir } from "./vaultDir";
import { bytesToBase64, isVaultPath, vaultAttachAdd, vaultAttachList, vaultErrorMessage } from "./vault";
import { vaultImageMarkdown } from "./vaultImages";
import { trackTabWork } from "./tabWork";

const MIME_TO_EXT: Record<string, string> = {
  "image/png":     "png",
  "image/jpeg":    "jpg",
  "image/jpg":     "jpg",
  "image/gif":     "gif",
  "image/webp":    "webp",
  "image/bmp":     "bmp",
  "image/svg+xml": "svg",
};

export function extFromMime(mime: string): string {
  return MIME_TO_EXT[mime.toLowerCase()] ?? "png";
}

/** Pull every image Blob out of a paste event. Empty array means "not an image paste".
 *  Accepts any clipboardData item whose MIME type starts with `image/` — Windows
 *  WebView2 sometimes reports screenshot pastes with `kind === "string"` rather than
 *  `kind === "file"`, so we don't filter on `kind`. We also fall back to
 *  `clipboardData.files` since some platforms only populate that list. */
export function extractImagesFromClipboard(e: ClipboardEvent): Blob[] {
  const out: Blob[] = [];
  const items = e.clipboardData?.items;
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it.type.startsWith("image/")) continue;
      const blob = it.getAsFile();
      if (blob) out.push(blob);
    }
  }
  if (out.length === 0) {
    const files = e.clipboardData?.files;
    if (files) {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        if (f.type.startsWith("image/")) out.push(f);
      }
    }
  }
  return out;
}

/** Given existing keys like ["assets/img-1.png", "assets/img-3.jpg"], compute the next filename
 *  (always under "assets/") with the given extension. Numbering is per-tab and avoids collisions
 *  with any existing attachment, regardless of extension. */
export function nextImageFilename(existingKeys: string[], ext: string): string {
  let max = 0;
  for (const k of existingKeys) {
    const m = k.match(/(?:^|\/)img-(\d+)\.[^.]+$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `img-${max + 1}.${ext}`;
}

export async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/** Persist a single pasted-image blob: write bytes to disk (temp folder for unsaved
 *  notes, `<note-dir>/assets/` for saved ones), record the attachment on the tab, and
 *  insert `![pasted-image](assets/img-N.<ext>)` at the editor's current selection. */
export async function handlePastedImage(
  editor: monaco.editor.IStandaloneCodeEditor,
  tabId: string,
  blob: Blob,
): Promise<void> {
  const tab = useAppStore.getState().tabs.find((t) => t.id === tabId);
  if (!tab) return;
  if (tab.filePath && isVaultPath(tab.filePath)) {
    // Tracked: closing a new item waits until the image is on it (lib/tabWork).
    await trackTabWork(tabId, handlePastedVaultImage(editor, tabId, tab.filePath, blob));
    return;
  }

  const ext = extFromMime(blob.type);
  const filename = nextImageFilename(Object.keys(tab.attachments ?? {}), ext);
  const relPath = `assets/${filename}`;
  const bytes = await blobToBytes(blob);

  const absPath = tab.filePath
    ? await writeAssetNextToNote(tab.filePath, relPath, bytes)
    : await writeTempImage(tabId, filename, bytes);

  useAppStore.getState().addAttachment(tabId, relPath, absPath);

  const sel = editor.getSelection();
  if (sel) {
    editor.executeEdits("paste-image", [{
      range: sel,
      text: `![pasted-image](${relPath})`,
    }]);
  }
}

/**
 * Pasted image in a Secure Vault note: stored as an encrypted attachment of the entry (the same
 * storage the attachments panel uses, so backups, sync and entry deletion cover it) and referenced
 * as `![pasted-image](vault-attachment:<id>)`. Nothing is written to disk. Over a limit (5 MB each,
 * 25 MB per vault, 20 per entry) it throws an Error whose message is meant for the user.
 */
async function handlePastedVaultImage(
  editor: monaco.editor.IStandaloneCodeEditor,
  tabId: string,
  path: string,
  blob: Blob,
): Promise<void> {
  try {
    const existing = await vaultAttachList(path);
    const used = await vaultAttachmentsUsed(await resolveVaultDir());
    const why = attachmentLimitError(blob.size, existing.length, used);
    if (why) throw new Error(why);
    const name = nextImageFilename(existing.map((a) => a.name), extFromMime(blob.type));
    // Bytes live only in this scope: read → encode → send.
    const meta = await vaultAttachAdd(path, name, bytesToBase64(await blobToBytes(blob)));
    // A new item remembers which files this tab put on it (lib/newItem).
    const fresh = useAppStore.getState().tabs.find((t) => t.id === tabId)?.newItem;
    if (fresh) useAppStore.getState().setTabNewItem(tabId, { ...fresh, files: [...fresh.files, meta.id] });
    const sel = editor.getSelection();
    if (sel) editor.executeEdits("paste-image", [{ range: sel, text: vaultImageMarkdown(meta.id) }]);
  } catch (e) {
    throw e instanceof Error ? e : new Error(vaultErrorMessage(e));
  }
}
