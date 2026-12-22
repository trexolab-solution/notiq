import { syntaxTree } from "@codemirror/language";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import type { EditorState, Range } from "@codemirror/state";

/**
 * Live preview in one pane: the markdown stays the text of the document, and these decorations only change how it is
 * drawn. Syntax marks (`**`, `#`, `[](…)`, `>` …) are hidden, except where the cursor is, so you edit the real text.
 */

/** Hides a range (the syntax marks). */
export const HIDE = Decoration.replace({});

const mark = (cls: string) => Decoration.mark({ class: cls });
export const MARKS = {
  strong: mark("cm-live-strong"),
  em: mark("cm-live-em"),
  strike: mark("cm-live-strike"),
  code: mark("cm-live-code-inline"),
  link: mark("cm-live-link"),
  dim: mark("cm-live-dim"),
};
const line = (cls: string) => Decoration.line({ class: cls });
export const LINES = {
  heading: [1, 2, 3, 4, 5, 6].map((n) => line(`cm-live-h cm-live-h${n}`)),
  quote: line("cm-live-quote"),
  code: line("cm-live-code"),
  done: line("cm-live-task-done"),
};

/** A bullet drawn in place of `-`, `*` or `+`. */
class BulletWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement("span"); s.className = "cm-live-bullet"; s.textContent = "\u2022"; return s; }
}
/** A horizontal rule drawn in place of `---`. */
class RuleWidget extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement("span"); s.className = "cm-live-rule"; return s; }
}
/** A task's `[ ]` / `[x]` as a checkbox that toggles the text. */
export class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly from: number) { super(); }
  eq(o: CheckboxWidget) { return o.checked === this.checked && o.from === this.from; }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-live-check";
    box.checked = this.checked;
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ changes: { from: this.from + 1, to: this.from + 2, insert: this.checked ? " " : "x" } });
    });
    return box;
  }
  ignoreEvent() { return false; }
}

export const BULLET = Decoration.replace({ widget: new BulletWidget() });
export const RULE = Decoration.replace({ widget: new RuleWidget() });

/** Does the selection touch `from..to`? (An unfocused editor shows everything rendered.) */
function touches(state: EditorState, from: number, to: number, focused: boolean): boolean {
  return focused && state.selection.ranges.some((r) => r.from <= to && r.to >= from);
}

/** Decorations for the parts of the document inside `ranges` (the visible ones). */
export function liveDecorations(state: EditorState, ranges: readonly { from: number; to: number }[], focused = true): DecorationSet {
  const out: Range<Decoration>[] = [];
  const doc = state.doc;
  const lineTouched = (pos: number) => { const l = doc.lineAt(pos); return touches(state, l.from, l.to, focused); };
  /** The mark and the space after it, so no stray space is left in front of the text. */
  const hideMark = (from: number, to: number) => out.push(HIDE.range(from, doc.sliceString(to, to + 1) === " " ? to + 1 : to));

  for (const r of ranges) {
    syntaxTree(state).iterate({
      from: r.from, to: r.to,
      enter(node) {
        const name = node.name;
        const heading = /^ATXHeading([1-6])$/.exec(name);
        if (heading) {
          out.push(LINES.heading[Number(heading[1]) - 1].range(doc.lineAt(node.from).from));
          const m = node.node.getChild("HeaderMark");
          if (m && !lineTouched(node.from)) hideMark(m.from, m.to);
          return;
        }
        if (name === "StrongEmphasis" || name === "Emphasis" || name === "Strikethrough" || name === "InlineCode") {
          const deco = name === "StrongEmphasis" ? MARKS.strong : name === "Emphasis" ? MARKS.em : name === "Strikethrough" ? MARKS.strike : MARKS.code;
          out.push(deco.range(node.from, node.to));
          if (!touches(state, node.from, node.to, focused)) {
            for (const m of node.node.getChildren(name === "InlineCode" ? "CodeMark" : name === "Strikethrough" ? "StrikethroughMark" : "EmphasisMark")) out.push(HIDE.range(m.from, m.to));
          }
          return;
        }
        if (name === "Link" && node.node.getChild("URL")) {
          const marks = node.node.getChildren("LinkMark");
          if (marks.length >= 2) {
            out.push(MARKS.link.range(marks[0].to, marks[1].from));
            if (!touches(state, node.from, node.to, focused)) {
              out.push(HIDE.range(node.from, marks[0].to));
              out.push(HIDE.range(marks[1].from, node.to));
            }
          }
          return;
        }
        if (name === "Blockquote") {
          for (let n = doc.lineAt(node.from).number; n <= doc.lineAt(node.to).number; n++) out.push(LINES.quote.range(doc.line(n).from));
          return;
        }
        if (name === "QuoteMark") { if (!lineTouched(node.from)) hideMark(node.from, node.to); return; }
        if (name === "ListMark") {
          const text = doc.sliceString(node.from, node.to);
          const isTask = node.node.nextSibling?.name === "Task";
          if (/^[-*+]$/.test(text) && !lineTouched(node.from)) {
            if (isTask) hideMark(node.from, node.to); else out.push(BULLET.range(node.from, node.to));
          }
          return;
        }
        if (name === "TaskMarker") {
          const checked = /x/i.test(doc.sliceString(node.from, node.to));
          out.push(Decoration.replace({ widget: new CheckboxWidget(checked, node.from) }).range(node.from, node.to));
          if (checked) out.push(LINES.done.range(doc.lineAt(node.from).from));
          return;
        }
        if (name === "FencedCode") {
          for (let n = doc.lineAt(node.from).number; n <= doc.lineAt(node.to).number; n++) out.push(LINES.code.range(doc.line(n).from));
          for (const m of node.node.getChildren("CodeMark")) out.push(MARKS.dim.range(m.from, m.to));
          return;
        }
        if (name === "HorizontalRule" && !lineTouched(node.from)) out.push(RULE.range(node.from, node.to));
      },
    });
  }
  return Decoration.set(out, true);
}
