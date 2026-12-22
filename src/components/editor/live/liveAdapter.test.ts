// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createLiveAdapter } from "./liveAdapter";

let view: EditorView | null = null;
function open(doc: string) {
  const adapter = createLiveAdapter("t1");
  view = new EditorView({ parent: document.body, state: EditorState.create({ doc, extensions: [adapter.extension] }) });
  adapter.attach(view);
  return { adapter, editor: adapter.editor, view };
}
afterEach(() => { view?.destroy(); view = null; });

const range = (l1: number, c1: number, l2: number, c2: number) => ({ startLineNumber: l1, startColumn: c1, endLineNumber: l2, endColumn: c2 });

describe("live editor adapter", () => {
  it("reads the text in lines and columns, and names the model after its tab", () => {
    const { editor } = open("one\ntwo three");
    const model = editor.getModel()!;
    expect(model.uri.path).toBe("/t1");
    expect(model.getValueInRange(range(2, 1, 2, 4))).toBe("two");
    expect(model.getPositionAt(5)).toEqual({ lineNumber: 2, column: 2 });
    expect(model.getOffsetAt({ lineNumber: 2, column: 2 })).toBe(5);
  });

  it("replaces the selection and leaves the cursor after the new text", () => {
    const { editor, view } = open("one two");
    view.dispatch({ selection: { anchor: 4, head: 7 } });
    const sel = editor.getSelection()!;
    expect(sel.isEmpty()).toBe(false);
    editor.executeEdits("test", [{ range: sel, text: "**two**" }]);
    expect(view.state.doc.toString()).toBe("one **two**");
    expect(view.state.selection.main.head).toBe(11);
  });

  it("tells listeners about the cursor, and forgets the editor once disposed", () => {
    const { adapter, editor, view } = open("abc");
    const seen = vi.fn();
    editor.onDidChangeCursorSelection(seen);
    view.dispatch({ selection: { anchor: 2 } });
    expect(seen).toHaveBeenCalledOnce();
    adapter.dispose();
    expect(editor.getModel()).toBeNull();
  });
});
