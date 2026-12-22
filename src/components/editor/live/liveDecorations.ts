import { syntaxTree } from "@codemirror/language";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { parseVaultImageRef } from "../../../lib/vaultImages";
import { Facet, type EditorState, type Range } from "@codemirror/state";
import katex from "katex";
import { frontmatterEnd } from "./liveBlocks";
import { copyButton } from "./liveCopy";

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
  highlight: mark("cm-live-highlight"),
  wiki: mark("cm-live-wikilink"),
  olMark: mark("cm-live-olmark"),
  sub: mark("cm-live-sub"),
  sup: mark("cm-live-sup"),
  footRef: mark("cm-live-footref"),
  footId: mark("cm-live-footid"),
  html: mark("cm-live-html"),
  done: mark("cm-live-task-text-done"),
  tag: {
    u: mark("cm-live-h-u"), mark: mark("cm-live-h-mark"), kbd: mark("cm-live-h-kbd"), small: mark("cm-live-h-small"),
    sub: mark("cm-live-sub"), sup: mark("cm-live-sup"), b: mark("cm-live-strong"), i: mark("cm-live-em"),
    strong: mark("cm-live-strong"), em: mark("cm-live-em"), del: mark("cm-live-strike"), s: mark("cm-live-strike"),
    ins: mark("cm-live-h-u"), code: mark("cm-live-code-inline"), a: mark("cm-live-link"),
  } as Record<string, Decoration>,
};
const line = (cls: string) => Decoration.line({ class: cls });
export const LINES = {
  heading: [1, 2, 3, 4, 5, 6].map((n) => line(`cm-live-h cm-live-h${n}`)),
  quote: line("cm-live-quote"),
  code: line("cm-live-code"),
  quoteDeep: [1, 2, 3, 4].map((n) => line(`cm-live-qd${n}`)),
  callout: line("cm-live-callout"),
  calloutTitle: line("cm-live-callout-title"),
  frontmatter: line("cm-live-frontmatter"),
  fenceEnd: line("cm-live-fence-end"),
  footdef: line("cm-live-footdef"),
  term: line("cm-live-dt"),
  definition: line("cm-live-dd"),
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

/** An image drawn in place of `![alt](url)`; only addresses the page can load (http, https, data) are drawn. */
/** Loads a picture stored encrypted in the vault; null outside a vault note. */
export interface VaultImages { acquire(id: string): Promise<string>; release(id: string): void }
export const vaultImages = Facet.define<VaultImages | null, VaultImages | null>({ combine: (v) => v[0] ?? null });

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly title = "") { super(); }
  eq(o: ImageWidget) { return o.src === this.src && o.alt === this.alt && o.title === this.title; }
  toDOM(view: EditorView) {
    const img = document.createElement("img");
    img.className = "cm-live-image";
    const vaultId = parseVaultImageRef(this.src);
    const vault = vaultId ? view.state.facet(vaultImages) : null;
    if (vaultId && vault) {
      release.set(img, () => vault.release(vaultId));
      vault.acquire(vaultId).then(
        (url) => { img.src = url; },
        () => { img.dispatchEvent(new Event("error")); },
      );
    } else img.src = this.src;
    img.alt = this.alt;
    img.title = this.title || this.alt;   // shown on hover, like Preview
    img.addEventListener("error", () => { img.replaceWith(Object.assign(document.createElement("span"), { className: "cm-live-image-missing", textContent: this.alt || "image not found" })); });
    return img;
  }
  /** A decrypted picture is dropped as soon as it is no longer drawn. */
  destroy(dom: HTMLElement) { release.get(dom)?.(); }
}
const release = new WeakMap<HTMLElement, () => void>();
/** Inline math drawn by KaTeX. */
class MathWidget extends WidgetType {
  constructor(readonly tex: string) { super(); }
  eq(o: MathWidget) { return o.tex === this.tex; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-live-math";
    try { s.innerHTML = katex.renderToString(this.tex, { throwOnError: false, output: "html" }); }
    catch { s.textContent = this.tex; }
    return s;
  }
}
/** `&amp;`, `&copy;` … drawn as the character. */
class EntityWidget extends WidgetType {
  constructor(readonly entity: string) { super(); }
  eq(o: EntityWidget) { return o.entity === this.entity; }
  toDOM() {
    const t = document.createElement("textarea");
    t.innerHTML = this.entity;
    const s = document.createElement("span");
    s.textContent = t.value;
    return s;
  }
}
export const isDrawableImage = (src: string) => /^(https?:|data:image\/)/i.test(src);

/** How an image address in the note becomes one the page can load; null leaves the markdown as text. */
export const imageResolver = Facet.define<(src: string) => string | null, (src: string) => string | null>({
  combine: (v) => v[0] ?? ((src) => (isDrawableImage(src) ? src : null)),
});

const REFERENCE = /^ {0,3}\[([^\]^][^\]]*)\]:\s*<?([^\s>]+)>?/;
const ABBR = /^\*\[([^\]]+)\]:\s*(.+)$/;
const FOOTDEF = /^\[\^([^\]\s]+)\]:/;
const DEFINITION = /^:[ \t]+/;
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const RTL_LINE = Decoration.line({ attributes: { dir: "auto" } });

/** `[label]: url` and `*[ABBR]: meaning` lines, which other lines point at. */
export function definitions(state: EditorState) {
  const refs = new Map<string, string>(), abbrs = new Map<string, string>();
  for (const text of state.doc.iterLines()) {
    const r = REFERENCE.exec(text);
    if (r) refs.set(r[1].toLowerCase(), r[2]);
    const a = ABBR.exec(text);
    if (a) abbrs.set(a[1], a[2].trim());
  }
  return { refs, abbrs };
}

/** The style properties a note's HTML may set: looks only, nothing that moves or covers the page. */
export const SAFE_STYLE = ["color", "background-color", "text-align", "font-weight", "font-style", "text-decoration"];
export function safeStyle(css: string): string {
  const out: string[] = [];
  for (const part of css.split(";")) {
    const i = part.indexOf(":");
    const prop = part.slice(0, i).trim().toLowerCase(), value = part.slice(i + 1).trim();
    if (i > 0 && SAFE_STYLE.includes(prop) && /^[#\w\s.,%()-]+$/.test(value) && !/url|expression/i.test(value)) out.push(`${prop}: ${value}`);
  }
  return out.join("; ");
}

/** The first line of a code block while the cursor is elsewhere: the language and a copy button, not ```. */
class FenceWidget extends WidgetType {
  constructor(readonly lang: string, readonly code: string) { super(); }
  eq(o: FenceWidget) { return o.lang === this.lang && o.code === this.code; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-live-fence";
    const lang = document.createElement("span");
    lang.textContent = this.lang;
    s.append(lang, copyButton(this.code));
    return s;
  }
  /** The button's clicks are its own; a click anywhere else on the line goes to the editor. */
  ignoreEvent(e: Event) { return !!(e.target as Element | null)?.closest?.("button"); }
}

/** "Note", "Tip" … drawn where `[!note]` is, for a callout that has no title of its own. */
class CalloutLabel extends WidgetType {
  constructor(readonly type: string) { super(); }
  eq(o: CalloutLabel) { return o.type === this.type; }
  toDOM() { const s = document.createElement("span"); s.textContent = this.type[0].toUpperCase() + this.type.slice(1).toLowerCase(); return s; }
}

export const BULLET = Decoration.replace({ widget: new BulletWidget() });
export const RULE = Decoration.replace({ widget: new RuleWidget() });

/** Does the selection touch `from..to`? (An unfocused editor shows everything rendered.) */
export function touches(state: EditorState, from: number, to: number, focused: boolean): boolean {
  return focused && state.selection.ranges.some((r) => r.from <= to && r.to >= from);
}

const CALLOUT = /^>\s*\[!([A-Za-z]+)\][+-]?\s*(.*)$/;
const INLINE_TEXT = /==([^=\n]+)==|\[\[([^\]\n]+)\]\]|\$([^$\n]+)\$|(?<!~)~([^~\s]+)~(?!~)|(?<!\^)\^([^^\s]+)\^|\[\^([^\]\s]+)\](?!:)/g;
const HTML_PAIR = /<(u|mark|kbd|small|sub|sup|b|i|strong|em|del|ins|s|code|abbr|span|a|font)(\s[^<>\n]*)?>([^<\n]*)<\/\1>/g;
const ATTR = (attrs: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs)?.slice(1).find((v) => v !== undefined) ?? "";

/** Decorations for the parts of the document inside `ranges` (the visible ones). */
export function liveDecorations(state: EditorState, ranges: readonly { from: number; to: number }[], focused = true): DecorationSet {
  const out: Range<Decoration>[] = [];
  const doc = state.doc;
  const lineTouched = (pos: number) => { const l = doc.lineAt(pos); return touches(state, l.from, l.to, focused); };
  /** The mark and the space after it, so no stray space is left in front of the text. */
  const hideMark = (from: number, to: number) => out.push(HIDE.range(from, doc.sliceString(to, to + 1) === " " ? to + 1 : to));
  const front = frontmatterEnd(state);

  const { refs, abbrs } = definitions(state);
  const resolve = state.facet(imageResolver);
  const abbrPattern = abbrs.size ? new RegExp(`(?<![\\w*\\[])(${[...abbrs.keys()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\w\\]])`, "g") : null;
  const inCodeBlock = (pos: number) => {
    for (let n: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) if (n.name === "FencedCode" || n.name === "CodeBlock") return true;
    return false;
  };

  // Things that are a matter of whole lines: footnotes, definition lists, abbreviations, right-to-left text.
  for (const r of ranges) {
    for (let n = doc.lineAt(r.from).number; n <= doc.lineAt(r.to).number; n++) {
      const l = doc.line(n);
      if (l.from < front || inCodeBlock(l.from)) continue;
      const near = touches(state, l.from, l.to, focused);
      if (RTL.test(l.text)) out.push(RTL_LINE.range(l.from));
      const foot = FOOTDEF.exec(l.text);
      if (foot) {
        const id = l.from + 2, close = id + foot[1].length;
        out.push(LINES.footdef.range(l.from), MARKS.footId.range(id, close));
        if (!near) out.push(HIDE.range(l.from, id), HIDE.range(close, close + 2));
      }
      if (ABBR.test(l.text)) out.push(MARKS.dim.range(l.from, l.to));
      const def = DEFINITION.exec(l.text);
      if (def) {
        // The term is the line above, with at most one blank line between.
        let t = n - 1;
        if (t > 0 && !doc.line(t).text.trim()) t--;
        const term = t > 0 ? doc.line(t).text : "";
        if (term.trim()) {
          out.push(LINES.definition.range(l.from));
          if (!DEFINITION.test(term)) out.push(LINES.term.range(doc.line(t).from));
          if (!near) out.push(HIDE.range(l.from, l.from + def[0].length));
        }
      }
    }
  }

  // The front matter at the top is metadata: dimmed, and not read as a rule and a heading.
  if (front > 0) for (let n = 1; n <= doc.lineAt(front).number; n++) out.push(LINES.frontmatter.range(doc.line(n).from));

  for (const r of ranges) {
    syntaxTree(state).iterate({
      from: r.from, to: r.to,
      enter(node) {
        if (node.to <= front && node.name !== "Document") return false;
        const name = node.name;
        const heading = /^ATXHeading([1-6])$/.exec(name);
        if (heading) {
          out.push(LINES.heading[Number(heading[1]) - 1].range(doc.lineAt(node.from).from));
          const m = node.node.getChild("HeaderMark");
          if (m && !lineTouched(node.from)) hideMark(m.from, m.to);
          return;
        }
        const setext = /^SetextHeading([12])$/.exec(name);
        if (setext) {
          // The text lines are the heading; the === or --- line under it stays, dimmed.
          const first = doc.lineAt(node.from), last = doc.lineAt(node.to);
          for (let n = first.number; n < last.number; n++) out.push(LINES.heading[Number(setext[1]) - 1].range(doc.line(n).from));
          out.push(MARKS.dim.range(last.from, last.to));
          return;
        }
        if (name === "StrongEmphasis" || name === "Emphasis" || name === "Strikethrough" || name === "InlineCode") {
          const deco = name === "StrongEmphasis" ? MARKS.strong : name === "Emphasis" ? MARKS.em : name === "Strikethrough" ? MARKS.strike : MARKS.code;
          out.push(deco.range(node.from, node.to));
          if (!touches(state, node.from, node.to, focused)) {
            for (const m of node.node.getChildren(name === "InlineCode" ? "CodeMark" : name === "Strikethrough" ? "StrikethroughMark" : "EmphasisMark")) out.push(HIDE.range(m.from, m.to));
          }
          return name === "InlineCode" ? false : undefined;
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
        if (name === "Image") {
          const url = node.node.getChild("URL");
          const marks = node.node.getChildren("LinkMark");
          if (marks.length >= 2 && !touches(state, node.from, node.to, focused)) {
            const alt = doc.sliceString(marks[0].to, marks[1].from);
            const label = node.node.getChild("LinkLabel");
            const titled = node.node.getChild("LinkTitle");
            const title = titled ? doc.sliceString(titled.from + 1, titled.to - 1) : "";
            const key = (label ? doc.sliceString(label.from + 1, label.to - 1) : "") || alt;
            const raw = url ? doc.sliceString(url.from, url.to) : refs.get(key.toLowerCase());
            const src = raw ? resolve(raw.replace(/^<|>$/g, "")) : null;
            if (src) out.push(Decoration.replace({ widget: new ImageWidget(src, alt, title) }).range(node.from, node.to));
          }
          return false;
        }
        if (name === "Escape") { if (!touches(state, node.from, node.to, focused)) out.push(HIDE.range(node.from, node.from + 1)); return false; }
        if (name === "Entity") {
          if (!touches(state, node.from, node.to, focused)) out.push(Decoration.replace({ widget: new EntityWidget(doc.sliceString(node.from, node.to)) }).range(node.from, node.to));
          return false;
        }
        if (name === "LinkReference") {
          if (FOOTDEF.test(doc.lineAt(node.from).text)) return false;
          out.push(MARKS.dim.range(node.from, node.to));   // hidden altogether by liveBlocks until the cursor is there
          return false;
        }
        if (name === "Link" && node.node.getChild("LinkLabel")) {
          // [text][label]: only the text shows
          const marks = node.node.getChildren("LinkMark");
          const label = node.node.getChild("LinkLabel")!;
          if (marks.length >= 2) {
            out.push(MARKS.link.range(marks[0].to, marks[1].from));
            if (!touches(state, node.from, node.to, focused)) { out.push(HIDE.range(node.from, marks[0].to)); out.push(HIDE.range(marks[1].from, label.to)); }
          }
          return;
        }
        if (name === "Autolink") {
          const marks = node.node.getChildren("LinkMark");
          out.push(MARKS.link.range(node.from, node.to));
          if (marks.length >= 2 && !touches(state, node.from, node.to, focused)) { out.push(HIDE.range(marks[0].from, marks[0].to)); out.push(HIDE.range(marks[1].from, marks[1].to)); }
          return false;
        }
        if (name === "Blockquote") {
          let depth = 0;
          for (let p: typeof node.node | null = node.node; p; p = p.parent) if (p.name === "Blockquote") depth++;
          const first = doc.lineAt(node.from), last = doc.lineAt(node.to);
          const callout = depth === 1 ? CALLOUT.exec(first.text) : null;
          for (let n = first.number; n <= last.number; n++) {
            const l = doc.line(n);
            out.push(LINES.quote.range(l.from));
            out.push(LINES.quoteDeep[Math.min(depth, 4) - 1].range(l.from));
            if (callout) {
              out.push((n === first.number ? LINES.calloutTitle : LINES.callout).range(l.from));
              out.push(Decoration.line({ class: `cm-live-co-${callout[1].toLowerCase()}` }).range(l.from));
            }
          }
          if (callout && !lineTouched(first.from)) {
            const at = first.from + first.text.indexOf("[!");
            const end = at + 2 + callout[1].length + 1;   // "[!note]"
            out.push(callout[2] ? HIDE.range(at, end) : Decoration.replace({ widget: new CalloutLabel(callout[1]) }).range(at, end));
          }
          return;
        }
        if (name === "QuoteMark") { if (!lineTouched(node.from)) hideMark(node.from, node.to); return; }
        if (name === "ListMark") {
          const text = doc.sliceString(node.from, node.to);
          const isTask = node.node.nextSibling?.name === "Task";
          if (/^[-*+]$/.test(text) && !lineTouched(node.from)) {
            if (isTask) hideMark(node.from, node.to); else out.push(BULLET.range(node.from, node.to));
          } else if (/^\d+[.)]$/.test(text)) out.push(MARKS.olMark.range(node.from, node.to));
          return;
        }
        if (name === "TaskMarker") {
          const checked = /x/i.test(doc.sliceString(node.from, node.to));
          out.push(Decoration.replace({ widget: new CheckboxWidget(checked, node.from) }).range(node.from, node.to));
          const task = node.node.parent;
          if (checked && task && task.to > node.to) out.push(MARKS.done.range(node.to, task.to));
          return;
        }
        if (name === "FencedCode" || name === "CodeBlock") {
          for (let n = doc.lineAt(node.from).number; n <= doc.lineAt(node.to).number; n++) out.push(LINES.code.range(doc.line(n).from));
          const marks = node.node.getChildren("CodeMark");
          if (name === "FencedCode" && marks.length && !touches(state, node.from, node.to, focused)) {
            const info = node.node.getChild("CodeInfo");
            const code = node.node.getChildren("CodeText").map((c) => doc.sliceString(c.from, c.to)).join("");
            const first = doc.lineAt(marks[0].from);
            // A block inside a list is indented: the indent is not part of the code, and left on the first line it
            // would push the header down onto a line of its own.
            const before = doc.sliceString(first.from, marks[0].from);
            const indent = /^[ \t]*$/.test(before) ? before.length : 0;
            out.push(Decoration.replace({ widget: new FenceWidget(info ? doc.sliceString(info.from, info.to) : "", code) }).range(marks[0].from - indent, first.to));
            for (let n = first.number + 1; indent && n <= doc.lineAt(node.to).number; n++) {
              const l = doc.line(n);
              const k = Math.min(indent, /^[ \t]*/.exec(l.text)![0].length);
              if (k) out.push(HIDE.range(l.from, l.from + k));
            }
            const last = marks[marks.length - 1];
            if (marks.length > 1 && doc.lineAt(last.from).number > first.number) {
              out.push(HIDE.range(last.from, last.to), LINES.fenceEnd.range(doc.lineAt(last.from).from));
            }
          } else for (const m of marks) out.push(MARKS.dim.range(m.from, m.to));
          for (const q of node.node.getChildren("QuoteMark")) if (!lineTouched(q.from)) hideMark(q.from, q.to);
          return false;
        }
        if (name === "HorizontalRule" && !lineTouched(node.from)) out.push(RULE.range(node.from, node.to));
        // ==highlight==, [[wiki links]] and $math$ are not markdown syntax: found in the text of plain paragraphs and headings.
        if (name === "Paragraph" || /^ATXHeading/.test(name)) {
          const text = doc.sliceString(node.from, node.to);
          for (const m of text.matchAll(INLINE_TEXT)) {
            const from = node.from + (m.index ?? 0), to = from + m[0].length;
            const near = touches(state, from, to, focused);
            if (m[1] !== undefined) {
              out.push(MARKS.highlight.range(from + 2, to - 2));
              if (!near) { out.push(HIDE.range(from, from + 2)); out.push(HIDE.range(to - 2, to)); }
            } else if (m[2] !== undefined) {
              out.push(MARKS.wiki.range(from + 2, to - 2));
              if (!near) { out.push(HIDE.range(from, from + 2)); out.push(HIDE.range(to - 2, to)); }
            } else if (m[3] !== undefined && !near && !/^\s|\s$/.test(m[3])) {
              out.push(Decoration.replace({ widget: new MathWidget(m[3]) }).range(from, to));
            } else if (m[4] !== undefined || m[5] !== undefined) {
              out.push((m[4] !== undefined ? MARKS.sub : MARKS.sup).range(from + 1, to - 1));
              if (!near) { out.push(HIDE.range(from, from + 1)); out.push(HIDE.range(to - 1, to)); }
            } else if (m[6] !== undefined) {
              out.push(MARKS.footRef.range(from + 2, to - 1));
              if (!near) out.push(HIDE.range(from, from + 2), HIDE.range(to - 1, to));
            }
          }
          if (abbrPattern) {
            for (const m of text.matchAll(abbrPattern)) {
              const from = node.from + (m.index ?? 0);
              if (!ABBR.test(doc.lineAt(from).text)) out.push(Decoration.mark({ class: "cm-live-abbr", attributes: { title: abbrs.get(m[1])! } }).range(from, from + m[1].length));
            }
          }
        }
        // A few inline HTML tags (<u>, <mark>, <kbd> …) are drawn; other HTML stays as source, dimmed.
        if (name === "Paragraph" || name === "HTMLBlock" || /^ATXHeading/.test(name)) {
          const text = doc.sliceString(node.from, node.to);
          let any = false;
          for (const m of text.matchAll(HTML_PAIR)) {
            any = true;
            const from = node.from + (m.index ?? 0), to = from + m[0].length;
            const attrs = m[2] ?? "", open = m[1].length + attrs.length + 2, close = m[1].length + 3;
            if (to - close <= from + open) continue;
            const extra: Record<string, string> = {};
            const css = safeStyle([ATTR(attrs, "style"), m[1] === "font" && ATTR(attrs, "color") ? `color: ${ATTR(attrs, "color")}` : ""].join(";"));
            if (css) extra.style = css;
            const title = ATTR(attrs, "title");
            if (title) extra.title = title;
            if (MARKS.tag[m[1]]) out.push(MARKS.tag[m[1]].range(from + open, to - close));
            if (m[1] === "abbr") out.push(Decoration.mark({ class: "cm-live-abbr", attributes: extra }).range(from + open, to - close));
            else if (css || title) out.push(Decoration.mark({ attributes: extra }).range(from + open, to - close));
            if (!touches(state, from, to, focused)) { out.push(HIDE.range(from, from + open)); out.push(HIDE.range(to - close, to)); }
          }
          if (name === "HTMLBlock" && !any) out.push(MARKS.html.range(node.from, node.to));
          return name === "HTMLBlock" ? false : undefined;
        }
      },
    });
  }
  return Decoration.set(out, true);
}
