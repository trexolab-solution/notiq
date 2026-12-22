import { useEffect, useRef } from "react";
import { Annotation, EditorState, type Extension } from "@codemirror/state";
import { EditorView, drawSelection, keymap } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { syntaxHighlighting } from "@codemirror/language";
import { classHighlighter } from "@lezer/highlight";
import { isLightTheme } from "../../../lib/themes";
import { search, searchKeymap } from "@codemirror/search";
import { useAppStore } from "../../../store";
import { useMonacoEditorPreferences } from "../../../store/selectors";
import { liveMarkdown } from "./liveExtension";
import { liveBlocks } from "./liveBlocks";
import "katex/dist/katex.min.css";
import "./live.css";

/** Marks a change that came from the tab (a reload, an AI edit), so it is not written back to the tab. */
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
      return { changes: [{ from: r.from, insert: mark }, { from: r.to, insert: mark }], range: r.extend(r.from + mark.length, r.to + mark.length) };
    }));
    return true;
  };
}

/**
 * A markdown note you edit and read in the same pane (no split): the syntax is hidden except where the cursor is.
 * Prototype of the CodeMirror based "Live" mode; the text in the tab stays plain markdown.
 */
export function LiveMarkdownEditor({ tabId, content }: { tabId: string; content: string }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const updateTabContent = useAppStore((s) => s.updateTabContent);
  const write = useRef(updateTabContent);
  write.current = updateTabContent;
  const { editorFontSize, fontFamily } = useMonacoEditorPreferences();
  const light = useAppStore((s) => isLightTheme(s.themeId));

  // One editor per tab: switching tabs builds a fresh state (and so a fresh undo history).
  useEffect(() => {
    if (!host.current) return;
    const extensions: Extension[] = [
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      syntaxHighlighting(classHighlighter),
      liveMarkdown,
      liveBlocks,
      search({ top: true }),
      keymap.of([
        { key: "Mod-b", run: toggleWrap("**") },
        { key: "Mod-i", run: toggleWrap("*") },
        { key: "Mod-e", run: toggleWrap("`") },
        ...searchKeymap, ...historyKeymap, ...defaultKeymap,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !u.transactions.some((t) => t.annotation(fromTab))) write.current(tabId, u.state.doc.toString());
      }),
    ];
    const v = new EditorView({ parent: host.current, state: EditorState.create({ doc: content, extensions }) });
    view.current = v;
    return () => { v.destroy(); view.current = null; };
    // `content` is read once per tab; later changes are applied by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  // A change that did not come from typing here (reloaded file, AI edit): show it.
  useEffect(() => {
    const v = view.current;
    if (!v || v.state.doc.toString() === content) return;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: content }, annotations: fromTab.of(true) });
  }, [content]);

  return (
    <div ref={host} className="cm-live" data-testid="live-editor" data-light={light || undefined}
         style={{ fontSize: editorFontSize, fontFamily: fontFamily || undefined }} />
  );
}

export default LiveMarkdownEditor;
