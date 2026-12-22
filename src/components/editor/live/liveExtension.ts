import { syntaxTree } from "@codemirror/language";
import { searchPanelOpen } from "@codemirror/search";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { liveDecorations } from "./liveDecorations";

/** While the find panel has the focus, the match it selects still has to show its source. */
const active = (view: EditorView) => view.hasFocus || searchPanelOpen(view.state);

/** Draws the markdown rendered in place; only the visible part is decorated, and the cursor's own element shows its marks. */
export const liveMarkdown = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = liveDecorations(view.state, view.visibleRanges, active(view)); }
  update(u: ViewUpdate) {
    if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) {
      this.decorations = liveDecorations(u.state, u.view.visibleRanges, active(u.view));
    }
  }
}, {
  decorations: (v) => v.decorations,
  // The cursor steps over hidden marks instead of stopping inside them.
  provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none),
});
