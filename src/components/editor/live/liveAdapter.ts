/**
 * The part of Monaco's editor API that the app's editing tools use (formatting toolbar, image paste, AI actions and
 * their review bar, context menu, "insert into note"), answered by the Live (CodeMirror) editor. So those tools work
 * in both editors without a second copy of each.
 */
import { redo, redoDepth, selectAll, undo, undoDepth } from "@codemirror/commands";
import { Prec, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import type * as monaco from "monaco-editor";
import { openFind } from "./liveSearch";

type Pos = { lineNumber: number; column: number };
type Span = { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
type Listener<T> = (e: T) => void;

const setMarks = StateEffect.define<{ from: number; to: number; className: string }[]>();
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    for (const e of tr.effects) {
      if (e.is(setMarks)) return Decoration.set(e.value.filter((m) => m.to > m.from).map((m) => Decoration.mark({ class: m.className }).range(m.from, m.to)), true);
    }
    return set.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** monaco's KeyCode values for the keys a listener may care about. */
const KEY_CODES: Record<string, number> = { Enter: 3, Escape: 9, Tab: 2 };

function selectionOf(anchor: Pos, head: Pos) {
  const forward = anchor.lineNumber < head.lineNumber || (anchor.lineNumber === head.lineNumber && anchor.column <= head.column);
  const [start, end] = forward ? [anchor, head] : [head, anchor];
  return {
    startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: end.lineNumber, endColumn: end.column,
    selectionStartLineNumber: anchor.lineNumber, selectionStartColumn: anchor.column,
    positionLineNumber: head.lineNumber, positionColumn: head.column,
    isEmpty: () => start.lineNumber === end.lineNumber && start.column === end.column,
    getStartPosition: () => ({ ...start }),
    getEndPosition: () => ({ ...end }),
  };
}

export interface LiveAdapter {
  /** Goes into the CodeMirror state. */
  extension: Extension;
  /** Call once the view exists. */
  attach(view: EditorView): void;
  dispose(): void;
  editor: monaco.editor.IStandaloneCodeEditor;
}

export function createLiveAdapter(tabId: string): LiveAdapter {
  let view: EditorView | null = null;
  const selectionListeners = new Set<Listener<{ selection: ReturnType<typeof selectionOf> }>>();
  const blurListeners = new Set<Listener<void>>();
  const focusListeners = new Set<Listener<void>>();
  const keyListeners = new Set<Listener<Record<string, unknown>>>();
  const disposeListeners = new Set<Listener<void>>();
  const widgets = new Map<monaco.editor.IContentWidget, () => void>();

  const listen = <T,>(set: Set<Listener<T>>) => (cb: Listener<T>) => { set.add(cb); return { dispose: () => { set.delete(cb); } }; };

  // ── Positions ──────────────────────────────────────────────────────────────
  const doc = () => view!.state.doc;
  const toPos = (offset: number): Pos => {
    const line = doc().lineAt(Math.max(0, Math.min(offset, doc().length)));
    return { lineNumber: line.number, column: offset - line.from + 1 };
  };
  const toOffset = (p: Pos): number => {
    const line = doc().line(Math.max(1, Math.min(p.lineNumber, doc().lines)));
    return line.from + Math.max(0, Math.min(p.column - 1, line.length));
  };
  const offsets = (r: Span) => ({
    from: toOffset({ lineNumber: r.startLineNumber, column: r.startColumn }),
    to: toOffset({ lineNumber: r.endLineNumber, column: r.endColumn }),
  });
  const getSelection = () => {
    if (!view) return null;
    const { anchor, head } = view.state.selection.main;
    return selectionOf(toPos(anchor), toPos(head));
  };

  // ── The text ───────────────────────────────────────────────────────────────
  const model = {
    uri: { path: `/${tabId}` },
    getValue: () => doc().toString(),
    canUndo: () => undoDepth(view!.state) > 0,
    canRedo: () => redoDepth(view!.state) > 0,
    getValueLength: () => doc().length,
    getValueInRange: (r: Span) => { const { from, to } = offsets(r); return view!.state.sliceDoc(from, to); },
    getValueLengthInRange: (r: Span) => { const { from, to } = offsets(r); return to - from; },
    getLineContent: (n: number) => doc().line(n).text,
    getLineCount: () => doc().lines,
    getLineMaxColumn: (n: number) => doc().line(n).length + 1,
    getOffsetAt: toOffset,
    getPositionAt: toPos,
    getFullModelRange: () => {
      const end = toPos(doc().length);
      return { startLineNumber: 1, startColumn: 1, endLineNumber: end.lineNumber, endColumn: end.column };
    },
    getLanguageId: () => "markdown",
    getOptions: () => ({ tabSize: 2, insertSpaces: true, indentSize: 2 }),
  };

  // ── Floating widgets (AI review bar, selection toolbar) ───────────────────
  function place(widget: monaco.editor.IContentWidget) {
    const node = widget.getDomNode();
    const at = widget.getPosition();
    const coords = view && at?.position ? view.coordsAtPos(toOffset(at.position)) : null;
    if (!coords) { node.style.display = "none"; return; }
    node.style.position = "fixed";
    node.style.zIndex = "60";
    node.style.display = "";
    const { offsetWidth: w, offsetHeight: h } = node;
    const above = coords.top - h - 6;
    node.style.top = `${above >= 0 ? above : coords.bottom + 6}px`;
    node.style.left = `${Math.max(8, Math.min(coords.left, window.innerWidth - w - 8))}px`;
  }
  const placeAll = () => { for (const w of widgets.keys()) place(w); };

  const editor = {
    getModel: () => (view ? model : null),
    getSelection,
    getPosition: () => (view ? toPos(view.state.selection.main.head) : null),
    setPosition: (p: Pos) => { view?.dispatch({ selection: { anchor: toOffset(p) } }); },
    setSelection: (s: Span & { selectionStartLineNumber?: number; selectionStartColumn?: number; positionLineNumber?: number; positionColumn?: number }) => {
      if (!view) return;
      const { from, to } = offsets(s);
      const reversed = s.positionLineNumber === s.startLineNumber && s.positionColumn === s.startColumn && from !== to;
      view.dispatch({ selection: reversed ? { anchor: to, head: from } : { anchor: from, head: to }, scrollIntoView: true });
    },
    executeEdits: (_source: string, edits: { range: Span; text: string | null }[]) => {
      if (!view) return false;
      const changes = edits.map((e) => ({ ...offsets(e.range), insert: e.text ?? "" }));
      const set = view.state.changes(changes);
      // As in Monaco: an edit that covers the cursor leaves it after the new text.
      const head = view.state.selection.main.head;
      const hit = changes.find((c) => c.from <= head && head <= c.to);
      view.dispatch({ changes: set, ...(hit ? { selection: { anchor: set.mapPos(hit.from, -1) + view.state.toText(hit.insert).length } } : {}) });
      return true;
    },
    focus: () => view?.focus(),
    trigger: (_source: string, id: string, payload: unknown) => {
      if (!view) return;
      if (id === "type") view.dispatch(view.state.replaceSelection((payload as { text: string }).text), { scrollIntoView: true });
      else if (id === "undo") undo(view);
      else if (id === "redo") redo(view);
      else if (id === "editor.action.selectAll") selectAll(view);
      else if (id === "actions.find") openFind(view, false);
      else if (id === "editor.action.startFindReplaceAction") openFind(view, true);
    },
    getAction: () => null,
    getRawOptions: () => ({ readOnly: false }),
    getDomNode: () => view?.dom ?? null,
    getTargetAtClientPoint: (x: number, y: number) => {
      const offset = view?.posAtCoords({ x, y });
      return offset == null ? null : { position: toPos(offset) };
    },
    revealPositionInCenterIfOutsideViewport: (p: Pos) => {
      view?.dispatch({ effects: EditorView.scrollIntoView(toOffset(p), { y: "nearest" }) });
    },
    createDecorationsCollection: () => ({
      set: (list: { range: Span; options: { className?: string } }[]) => {
        view?.dispatch({ effects: setMarks.of(list.map((d) => ({ ...offsets(d.range), className: d.options.className ?? "" }))) });
      },
      clear: () => { view?.dispatch({ effects: setMarks.of([]) }); },
    }),
    addContentWidget: (w: monaco.editor.IContentWidget) => {
      const node = w.getDomNode();
      node.style.display = "none";
      document.body.appendChild(node);
      widgets.set(w, () => node.remove());
    },
    layoutContentWidget: (w: monaco.editor.IContentWidget) => { requestAnimationFrame(() => { if (widgets.has(w)) place(w); }); },
    removeContentWidget: (w: monaco.editor.IContentWidget) => { widgets.get(w)?.(); widgets.delete(w); },
    onDidChangeCursorSelection: listen(selectionListeners),
    onDidBlurEditorWidget: listen(blurListeners),
    onDidFocusEditorText: listen(focusListeners),
    onKeyDown: listen(keyListeners),
    onDidDispose: listen(disposeListeners),
  };

  const extension: Extension = [
    marks,
    // Before the editor's own keys: the review bar takes Enter and Escape while it is open.
    Prec.highest(EditorView.domEventHandlers({
      keydown: (e) => {
        if (!keyListeners.size) return false;
        let taken = false;
        const event = {
          keyCode: KEY_CODES[e.key] ?? 0, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey,
          preventDefault: () => { taken = true; e.preventDefault(); }, stopPropagation: () => e.stopPropagation(),
        };
        for (const cb of [...keyListeners]) cb(event);
        return taken;
      },
    })),
    EditorView.domEventHandlers({ scroll: () => { placeAll(); } }),
    EditorView.updateListener.of((u) => {
      if (u.selectionSet || u.docChanged) {
        const selection = getSelection();
        if (selection) for (const cb of [...selectionListeners]) cb({ selection });
      }
      if (u.focusChanged) for (const cb of [...(u.view.hasFocus ? focusListeners : blurListeners)]) cb();
      if (u.geometryChanged && widgets.size) requestAnimationFrame(placeAll);
    }),
  ];

  return {
    extension,
    attach: (v) => { view = v; },
    dispose: () => {
      for (const cb of [...disposeListeners]) cb();
      for (const remove of widgets.values()) remove();
      widgets.clear();
      view = null;
    },
    editor: editor as unknown as monaco.editor.IStandaloneCodeEditor,
  };
}
