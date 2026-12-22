import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as monaco from "monaco-editor";
import { applyFormat, detectActiveFormats, MarkdownToolbar, type FormatAction } from "../MarkdownToolbar";
import { registerEditor, unregisterEditor } from "../../../lib/activeEditor";
import { attachSelectionToolbar } from "../../../lib/ai/selectionToolbar";
import { aiActivity } from "../../../lib/ai/activity";
import { extractImagesFromClipboard, handlePastedImage } from "../../../lib/pasteImage";
import { formatDocument } from "../../../lib/formatter";
import { toast } from "../../../lib/toast";
import { isVaultPath } from "../../../lib/vault";
import { isVaultImageSrc } from "../../../lib/vaultImages";
import { vaultImageCache } from "../VaultImage";
import { createLiveAdapter } from "./liveAdapter";
import { NoteWidthHandle } from "../NoteWidthHandle";
import { Annotation, EditorSelection, EditorState, type Extension, type StateEffect } from "@codemirror/state";
import { EditorView, drawSelection, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { syntaxHighlighting } from "@codemirror/language";
import { classHighlighter } from "@lezer/highlight";
import { isLightTheme } from "../../../lib/themes";
import { convertFileSrc } from "@tauri-apps/api/core";
import { dirname, isAbsolute, joinPath } from "../../../lib/pathUtils";
import { imageResolver, isDrawableImage, vaultImages } from "./liveDecorations";
import { searchKeymap } from "@codemirror/search";
import { liveSearch } from "./liveSearch";
import { useAppStore } from "../../../store";
import { useMonacoEditorPreferences } from "../../../store/selectors";
import { liveMarkdown } from "./liveExtension";
import { liveBlocks } from "./liveBlocks";
import { liveLinkClick, liveLinkTooltip } from "./liveLinkTooltip";
import "katex/dist/katex.min.css";
import "./live.css";

/** Marks a change that came from the tab (a reload, an AI edit), so it is not written back to the tab. */
/** Image address in the note → one the page can load: attachments and relative paths resolve like in the preview. */
function resolveImage(tabId: string, src: string): string | null {
  if (isDrawableImage(src) || /^(blob|asset):/i.test(src)) return src;
  const own = useAppStore.getState().tabs.find((t) => t.id === tabId)?.filePath;
  if (isVaultImageSrc(src)) return own && isVaultPath(own) ? src : null;   // decrypted by the image widget
  if (!src || /^[a-z][a-z0-9+.-]+:/i.test(src)) return null;   // other schemes stay as text
  const tab = useAppStore.getState().tabs.find((t) => t.id === tabId);
  const path = tab?.attachments?.[src] ?? (isAbsolute(src) ? src : tab?.filePath ? joinPath(dirname(tab.filePath), src) : null);
  try { return path ? convertFileSrc(path) : null; } catch { return null; }
}

const fromTab = Annotation.define<boolean>();

/** Wraps the selection in `mark` (or removes it when already wrapped): Ctrl+B, Ctrl+I, Ctrl+E. */
function toggleWrap(mark: string) {
  return (view: EditorView) => {
    const { state } = view;
    view.dispatch(state.changeByRange((r) => {
      const before = state.sliceDoc(r.from - mark.length, r.from);
      const after = state.sliceDoc(r.to, r.to + mark.length);
      if (before === mark && after === mark) {
        return { changes: [{ from: r.from - mark.length, to: r.from }, { from: r.to, to: r.to + mark.length }], range: r.map(state.changes([{ from: r.from - mark.length, to: r.from }, { from: r.to, to: r.to + mark.length }]), -1) };
      }
      // The same text stays selected, now inside the marks; with no selection the cursor lands between them.
      return { changes: [{ from: r.from, insert: mark }, { from: r.to, insert: mark }], range: EditorSelection.range(r.anchor + mark.length, r.head + mark.length) };
    }));
    return true;
  };
}

/** Where each tab was left, for this session: switching tabs builds a new editor. */
const places = new Map<string, { anchor: number; head: number; scroll?: StateEffect<unknown> }>();

/** The same keys as the Source editor's (Ctrl+B, I, E are above). */
const FORMAT_KEYS: [string, FormatAction][] = [
  ["Mod-Shift-x", "strikethrough"], ["Mod-k", "link"], ["Mod-Alt-1", "h1"], ["Mod-Alt-2", "h2"], ["Mod-Alt-3", "h3"],
  ["Mod-Shift-8", "ul"], ["Mod-Shift-7", "ol"], ["Mod-Shift-9", "task"], ["Mod-Shift-.", "blockquote"],
  ["Mod-Alt-c", "codeblock"], ["Mod-Shift-h", "hr"], ["Mod-Shift-t", "table"],
];

/**
 * A markdown note you edit and read in the same pane (no split): the syntax is hidden except where the cursor is.
 * The text in the tab stays plain markdown.
 */
export function LiveMarkdownEditor({ tabId, content }: { tabId: string; content: string }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const updateTabContent = useAppStore((s) => s.updateTabContent);
  const write = useRef(updateTabContent);
  write.current = updateTabContent;
  const { editorFontSize, fontFamily } = useMonacoEditorPreferences();
  const light = useAppStore((s) => isLightTheme(s.themeId));
  const pendingJump = useAppStore((s) => s.pendingJump);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [activeFormats, setActiveFormats] = useState<Set<FormatAction>>(new Set());

  // One editor per tab: switching tabs builds a fresh state (and so a fresh undo history).
  // A layout effect, so the cleanup still finds the editor on the page and can read where it is scrolled to.
  useLayoutEffect(() => {
    if (!host.current) return;
    const adapter = createLiveAdapter(tabId);
    const editor = adapter.editor;
    const format = (action: FormatAction) => () => { applyFormat(editor, action); return true; };
    const extensions: Extension[] = [
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      syntaxHighlighting(classHighlighter),
      liveMarkdown,
      liveBlocks,
      liveLinkTooltip,
      liveLinkClick,
      EditorView.perLineTextDirection.of(true),
      imageResolver.of((src) => resolveImage(tabId, src)),
      liveSearch,
      adapter.extension,
      vaultImages.of({
        acquire: (id) => vaultImageCache.acquire(useAppStore.getState().tabs.find((t) => t.id === tabId)?.filePath ?? "", id),
        release: (id) => vaultImageCache.release(useAppStore.getState().tabs.find((t) => t.id === tabId)?.filePath ?? "", id),
      }),
      keymap.of([
        ...FORMAT_KEYS.map(([key, action]) => ({ key, run: format(action) })),
        { key: "Shift-Alt-f", run: () => { void formatDocument(editor).then((r) => { if (r.ok) toast.success("Document formatted"); else toast.error(`Format failed: ${r.message}`); }); return true; } },
        { key: "Mod-Shift-p", run: () => { window.dispatchEvent(new CustomEvent("app:command-palette")); return true; } },
        { key: "Mod-Shift-f", run: () => { window.dispatchEvent(new CustomEvent("app:global-search")); return true; } },
        { key: "Escape", run: () => { if (!aiActivity.isActive() || !aiActivity.cancelAll()) return false; toast.info("AI stopped"); return true; } },
        { key: "Mod-b", run: toggleWrap("**") },
        { key: "Mod-i", run: toggleWrap("*") },
        { key: "Mod-e", run: toggleWrap("`") },
        ...searchKeymap, ...historyKeymap, ...defaultKeymap,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !u.transactions.some((t) => t.annotation(fromTab))) write.current(tabId, u.state.doc.toString());
        if (u.selectionSet || u.docChanged) {
          const head = u.state.selection.main.head, line = u.state.doc.lineAt(head);
          useAppStore.getState().updateTabCursor(tabId, line.number, head - line.from + 1);
          const model = editor.getModel(), position = editor.getPosition();
          if (model && position) {
            const next = detectActiveFormats(model, position);
            setActiveFormats((prev) => ([...prev].sort().join() === [...next].sort().join() ? prev : next));
          }
        }
      }),
    ];
    const saved = places.get(tabId);
    const v = new EditorView({ parent: host.current, state: EditorState.create({ doc: content, extensions }), scrollTo: saved?.scroll });
    view.current = v;
    adapter.attach(v);
    editorRef.current = editor;
    registerEditor(editor);
    const detachToolbar = attachSelectionToolbar(editor, monaco);

    if (saved) v.dispatch({ selection: { anchor: Math.min(saved.anchor, v.state.doc.length), head: Math.min(saved.head, v.state.doc.length) } });

    // A pasted picture is written to disk (or into the vault) and linked, as in the Source editor.
    const onPaste = async (e: ClipboardEvent) => {
      const blobs = extractImagesFromClipboard(e);
      if (blobs.length === 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      try {
        for (const blob of blobs) await handlePastedImage(editor, tabId, blob);
        toast.success("Image pasted");
      } catch (err) {
        console.error("paste-image failed", err);
        toast.error(`Couldn't paste image: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    const node = host.current;
    node.addEventListener("paste", onPaste, { capture: true });

    // An editor that never scrolled keeps the saved place: React may run this effect twice, and the first run
    // goes before the place is applied.
    let scrolled = false;
    const onScroll = () => { scrolled = true; };
    v.scrollDOM.addEventListener("scroll", onScroll);

    return () => {
      const { anchor, head } = v.state.selection.main;
      places.set(tabId, { anchor, head, scroll: scrolled ? v.scrollSnapshot() : saved?.scroll });
      v.scrollDOM.removeEventListener("scroll", onScroll);
      node.removeEventListener("paste", onPaste, { capture: true });
      detachToolbar();
      unregisterEditor(editor);
      adapter.dispose();
      editorRef.current = null;
      v.destroy();
      view.current = null;
    };
    // `content` is read once per tab; later changes are applied by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  // A change that did not come from typing here (reloaded file, AI edit): show it.
  useEffect(() => {
    const v = view.current;
    if (!v || v.state.doc.toString() === content) return;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: content }, annotations: fromTab.of(true) });
  }, [content]);

  // Opened from a search result: put the cursor on the match.
  useEffect(() => {
    const v = view.current;
    if (!v || !pendingJump || pendingJump.tabId !== tabId) return;
    const { searchText, line } = pendingJump;
    const text = v.state.doc.toString().toLowerCase(), needle = searchText.toLowerCase();
    const from = line != null && line <= v.state.doc.lines ? v.state.doc.line(line).from : 0;
    let at = text.indexOf(needle, from);
    if (at < 0) at = text.indexOf(needle);
    if (at >= 0) {
      v.dispatch({ selection: { anchor: at, head: at + needle.length }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
      v.focus();
    }
    useAppStore.getState().clearPendingJump();
  }, [pendingJump, tabId]);

  return (
    <div className="cm-live-pane">
      <MarkdownToolbar editorRef={editorRef} activeFormats={activeFormats} showFormat showViewOptions={false} />
      <div className="cm-live-area">
        <div ref={host} className="cm-live" data-testid="live-editor" data-light={light || undefined}
             style={{ fontSize: editorFontSize, fontFamily: fontFamily || undefined }} />
        <NoteWidthHandle fallback="820px" />
      </div>
    </div>
  );
}

export default LiveMarkdownEditor;
