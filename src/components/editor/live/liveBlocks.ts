import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import DOMPurify from "dompurify";
import katex from "katex";
import { marked } from "marked";

/** Where the front matter (`---` … `---` at the very top) ends, or 0 when there is none. */
export function frontmatterEnd(state: EditorState): number {
  const doc = state.doc;
  if (doc.lines < 3 || doc.line(1).text.trimEnd() !== "---") return 0;
  for (let n = 2; n <= Math.min(doc.lines, 80); n++) {
    const t = doc.line(n).text.trimEnd();
    if (t === "---" || t === "...") return doc.line(n).to;
  }
  return 0;
}

/** Splits a table row into its cells (an escaped \| stays in the cell). */
export function splitRow(row: string): string[] {
  let t = row.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|") && !t.endsWith("\\|")) t = t.slice(0, -1);
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

const cellHtml = (md: string) => DOMPurify.sanitize(marked.parseInline(md, { async: false }) as string);

/** A markdown table drawn as a table. */
export class TableWidget extends WidgetType {
  constructor(readonly source: string) { super(); }
  eq(o: TableWidget) { return o.source === this.source; }
  get estimatedHeight() { return 28 * this.source.split("\n").length; }
  toDOM() {
    const lines = this.source.split("\n");
    const head = splitRow(lines[0] ?? "");
    const align = splitRow(lines[1] ?? "").map((c) => (/^:-+:$/.test(c) ? "center" : /-+:$/.test(c) ? "right" : /^:-+/.test(c) ? "left" : ""));
    const table = document.createElement("table");
    table.className = "cm-live-table";
    const row = (cells: string[], tag: "th" | "td") => {
      const tr = document.createElement("tr");
      cells.forEach((c, i) => {
        const cell = document.createElement(tag);
        cell.innerHTML = cellHtml(c);
        if (align[i]) cell.style.textAlign = align[i];
        tr.appendChild(cell);
      });
      return tr;
    };
    const thead = document.createElement("thead");
    thead.appendChild(row(head, "th"));
    const tbody = document.createElement("tbody");
    for (const l of lines.slice(2)) if (l.trim()) tbody.appendChild(row(splitRow(l), "td"));
    table.append(thead, tbody);
    const wrap = document.createElement("div");
    wrap.className = "cm-live-table-wrap";
    wrap.appendChild(table);
    return wrap;
  }
}

/** A `$$ … $$` block drawn by KaTeX. */
export class DisplayMathWidget extends WidgetType {
  constructor(readonly tex: string) { super(); }
  eq(o: DisplayMathWidget) { return o.tex === this.tex; }
  get estimatedHeight() { return 56; }
  toDOM() {
    const d = document.createElement("div");
    d.className = "cm-live-math-block";
    try { d.innerHTML = katex.renderToString(this.tex, { displayMode: true, throwOnError: false }); }
    catch { d.textContent = this.tex; }
    return d;
  }
}

let mermaidCount = 0;
/** A ```mermaid block drawn as a diagram (the library loads on first use). */
export class MermaidWidget extends WidgetType {
  constructor(readonly code: string) { super(); }
  eq(o: MermaidWidget) { return o.code === this.code; }
  get estimatedHeight() { return 160; }
  toDOM() {
    const box = document.createElement("div");
    box.className = "cm-live-mermaid";
    box.textContent = "Drawing diagram\u2026";
    const id = `live-mmd-${++mermaidCount}`;
    void import("mermaid").then(async ({ default: m }) => {
      m.initialize({ startOnLoad: false, theme: "dark", securityLevel: "strict", fontFamily: "Inter, Segoe UI, system-ui, sans-serif", fontSize: 14 });
      try {
        const { svg } = await m.render(id, this.code.trim());
        const svgEl = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
        box.textContent = "";
        if (svgEl instanceof SVGElement) box.appendChild(svgEl);
      } catch (err) {
        box.className = "cm-live-mermaid cm-live-mermaid-error";
        box.textContent = `Mermaid error: ${String(err).split("\n")[0]}`;
      }
    });
    return box;
  }
}

const selectionTouches = (state: EditorState, from: number, to: number) => state.selection.ranges.some((r) => r.from <= to && r.to >= from);

/** Blocks that span lines (tables, display math). Block decorations have to come from a state field, not a plugin. */
export function blockDecorations(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = [];
  const doc = state.doc;
  const tree = syntaxTree(state);
  const inCode: [number, number][] = [];
  tree.iterate({
    enter(node) {
      if (node.name === "FencedCode" || node.name === "CodeBlock") {
        inCode.push([node.from, node.to]);
        const info = node.node.getChild("CodeInfo");
        const text = node.node.getChild("CodeText");
        if (info && text && doc.sliceString(info.from, info.to).trim() === "mermaid" && !selectionTouches(state, node.from, node.to)) {
          out.push(Decoration.replace({ widget: new MermaidWidget(doc.sliceString(text.from, text.to)), block: true }).range(node.from, node.to));
        }
        return false;
      }
      if (node.name === "Table" && !selectionTouches(state, node.from, node.to)) {
        out.push(Decoration.replace({ widget: new TableWidget(doc.sliceString(node.from, node.to)), block: true }).range(node.from, node.to));
        return false;
      }
    },
  });
  const skipped = (pos: number) => inCode.some(([a, b]) => pos >= a && pos <= b);
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    const t = line.text.trim();
    if (!t.startsWith("$$") || skipped(line.from)) continue;
    let end = -1;
    let tex = "";
    if (t.length > 4 && t.endsWith("$$")) { end = n; tex = t.slice(2, -2); }
    else if (t === "$$") {
      for (let m = n + 1; m <= Math.min(doc.lines, n + 60); m++) if (doc.line(m).text.trim() === "$$") { end = m; break; }
      if (end > 0) tex = doc.sliceString(doc.line(n + 1).from, doc.line(end - 1).to);
      if (end > 0 && end === n + 1) tex = "";
    }
    if (end < 0 || !tex.trim()) continue;
    const from = line.from, to = doc.line(end).to;
    if (!selectionTouches(state, from, to)) out.push(Decoration.replace({ widget: new DisplayMathWidget(tex), block: true }).range(from, to));
    n = end;
  }
  return Decoration.set(out, true);
}

export const liveBlocks = StateField.define<DecorationSet>({
  create: (state) => blockDecorations(state),
  update(value, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return blockDecorations(tr.state);
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});
