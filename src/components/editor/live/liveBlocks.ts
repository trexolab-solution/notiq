import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import DOMPurify from "dompurify";
import katex from "katex";
import { marked } from "marked";
import { imageResolver, safeStyle } from "./liveDecorations";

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

/** Puts a note's HTML into an element: no style sheets or form controls, and styles that only change the look. */
function drawHtml(el: HTMLElement, html: string) {
  el.innerHTML = DOMPurify.sanitize(html, {
    FORBID_TAGS: ["style", "form", "input", "button", "textarea", "select"],
    FORBID_ATTR: ["class", "id"],
  });
  // Set through the DOM (a style attribute may be refused by the CSP).
  for (const styled of el.querySelectorAll<HTMLElement>("[style]")) {
    const css = safeStyle(styled.getAttribute("style") ?? "");
    styled.removeAttribute("style");
    for (const rule of css.split("; ").filter(Boolean)) styled.style.setProperty(rule.slice(0, rule.indexOf(":")), rule.slice(rule.indexOf(":") + 2));
  }
}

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
        drawHtml(cell, marked.parseInline(c, { async: false }) as string);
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

/** A block of HTML in the note drawn as HTML (sanitised), with any markdown inside it. */
export class HtmlWidget extends WidgetType {
  constructor(readonly source: string, readonly resolve: (src: string) => string | null) { super(); }
  eq(o: HtmlWidget) { return o.source === this.source; }
  get estimatedHeight() { return 24 * this.source.split("\n").length; }
  toDOM() {
    const d = document.createElement("div");
    d.className = "cm-live-html-block";
    drawHtml(d, marked.parse(this.source, { async: false }) as string);
    for (const img of d.querySelectorAll("img")) {
      const src = this.resolve(img.getAttribute("src") ?? "");
      if (src) img.setAttribute("src", src); else img.removeAttribute("src");
    }
    // A link must not navigate the app window away.
    d.addEventListener("click", (e) => { if ((e.target as Element).closest("a")) e.preventDefault(); });
    return d;
  }
  /** Opening and closing <details> stays with the page; any other click goes to the editor and shows the source. */
  ignoreEvent(e: Event) { return !!(e.target as Element | null)?.closest?.("summary"); }
}

/** The line where the `<tag>` opened on line `n` closes, or -1. */
function closingLine(state: EditorState, n: number, tag: string): number {
  let depth = 0;
  for (let m = n; m <= Math.min(state.doc.lines, n + 300); m++) {
    const t = state.doc.line(m).text;
    depth += (t.match(new RegExp(`<${tag}\\b`, "gi"))?.length ?? 0) - (t.match(new RegExp(`</${tag}>`, "gi"))?.length ?? 0);
    if (depth <= 0) return m;
  }
  return -1;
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

/** Blocks that span lines (tables, display math, HTML). Block decorations have to come from a state field, not a plugin. */
export function blockDecorations(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = [];
  const doc = state.doc;
  const tree = syntaxTree(state);
  const inCode: [number, number][] = [];
  const codeAt = (pos: number) => {
    for (let n: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, 1); n; n = n.parent) if (n.name === "FencedCode" || n.name === "CodeBlock") return true;
    return false;
  };
  const inHtml: [number, number][] = [];
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    const open = /^ {0,3}<(div|details)\b/i.exec(line.text);
    if (!open || codeAt(line.from)) continue;
    const end = closingLine(state, n, open[1]);
    if (end < 0) continue;
    const from = line.from, to = doc.line(end).to;
    if (!selectionTouches(state, from, to)) {
      inHtml.push([from, to]);
      out.push(Decoration.replace({ widget: new HtmlWidget(doc.sliceString(from, to), state.facet(imageResolver)), block: true }).range(from, to));
    }
    n = end;
  }
  const drawnAsHtml = (pos: number) => inHtml.some(([a, b]) => pos >= a && pos <= b);
  tree.iterate({
    enter(node) {
      if (node.name !== "Document" && drawnAsHtml(node.from)) return false;
      if (node.name === "HTMLBlock" && node.node.parent?.name === "Document") {
        const from = doc.lineAt(node.from).from, to = doc.lineAt(node.to).to;
        const source = doc.sliceString(from, to);
        // (<div> and <details> were taken whole above.)
        if (/^\s*<(?!(div|details)\b)[a-z]/i.test(source) && !selectionTouches(state, from, to)) out.push(Decoration.replace({ widget: new HtmlWidget(source, state.facet(imageResolver)), block: true }).range(from, to));
        return false;
      }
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
  // `[label]: url` lines only say where links go. They are taken out whole, with the blank line above, so no gap is left.
  const defs: [number, number][] = [];   // first and last line of each run
  tree.iterate({
    enter(node) {
      if (node.name !== "LinkReference") return;
      const first = doc.lineAt(node.from), last = doc.lineAt(node.to);
      if (node.node.parent?.name !== "Document" || /^\s*\[\^/.test(first.text)) return false;
      const run = defs[defs.length - 1];
      let gap = run ? run[1] + 1 : 0;
      while (run && gap < first.number && !doc.line(gap).text.trim()) gap++;
      if (run && gap >= first.number) run[1] = last.number; else defs.push([first.number, last.number]);
      return false;
    },
  });
  for (const [a, b] of defs) {
    const above = a > 1 && !doc.line(a - 1).text.trim() ? a - 1 : a;
    const from = doc.line(above).from, to = doc.line(b).to;
    if (!selectionTouches(state, from, to)) out.push(Decoration.replace({ block: true }).range(from, to));
  }
  const skipped = (pos: number) => inCode.some(([a, b]) => pos >= a && pos <= b);
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    const t = line.text.trim();
    if (!t.startsWith("$$") || skipped(line.from) || drawnAsHtml(line.from)) continue;
    let end = -1;
    let tex = "";
    if (t.length > 4 && t.endsWith("$$")) { end = n; tex = t.slice(2, -2); }
    else if (t === "$$") {
      for (let m = n + 1; m <= Math.min(doc.lines, n + 60); m++) {
        const next = doc.line(m).text.trim();
        if (next === "$$") end = m;
        if (next === "$$" || !next) break;   // a blank line ends the search: a lone $$ is just text
      }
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
