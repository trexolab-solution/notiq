// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { BULLET, CheckboxWidget, HIDE, LINES, MARKS, RULE, liveDecorations, safeStyle } from "./liveDecorations";

/** The decorations for `doc` with the cursor at `cursor` (or unfocused when null), as [from, to, kind] triples. */
function decorate(doc: string, cursor: number | null) {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })], selection: EditorSelection.cursor(Math.min(cursor ?? 0, doc.length)) });
  ensureSyntaxTree(state, doc.length, 5000);
  const kinds = new Map<unknown, string>([
    [HIDE, "hide"], [BULLET, "bullet"], [RULE, "rule"], [MARKS.strong, "strong"], [MARKS.em, "em"], [MARKS.strike, "strike"],
    [MARKS.code, "code"], [MARKS.sub, "sub"], [MARKS.sup, "sup"], [MARKS.highlight, "highlight"], [MARKS.wiki, "wiki"], [MARKS.footRef, "footref"], [MARKS.done, "taskdone"], [MARKS.html, "html"], [MARKS.tag.u, "u"], [MARKS.tag.kbd, "kbd"], [MARKS.link, "link"], [MARKS.dim, "dim"], [LINES.quote, "quote"], [LINES.code, "codeline"],
    ...LINES.heading.map((h, i) => [h, `h${i + 1}`] as [unknown, string]),
  ]);
  const found: [number, number, string][] = [];
  liveDecorations(state, [{ from: 0, to: doc.length }], cursor !== null).between(0, doc.length, (from, to, value) => {
    const spec = value.spec as { widget?: unknown };
    found.push([from, to, kinds.get(value) ?? (spec.widget instanceof CheckboxWidget ? "checkbox" : (spec.widget as object | undefined)?.constructor.name ?? "other")]);
  });
  return found;
}
const has = (found: [number, number, string][], from: number, to: number, kind: string) => found.some((f) => f[0] === from && f[1] === to && f[2] === kind);

describe("live markdown decorations", () => {
  it("hides the # of a heading and styles the line, until the cursor is on that line", () => {
    const away = decorate("# Title\n\ntext", 12);
    expect(has(away, 0, 0, "h1")).toBe(true);
    expect(has(away, 0, 2, "hide")).toBe(true);   // the "# " (mark and its space)
    const on = decorate("# Title\n\ntext", 3);
    expect(has(on, 0, 0, "h1")).toBe(true);
    expect(on.some((f) => f[2] === "hide")).toBe(false);
  });

  it("hides ** and * around bold and italic, and shows them while the cursor is inside", () => {
    const doc = "a **bold** and *it* z";
    const away = decorate(doc, 0);
    expect(has(away, 2, 10, "strong")).toBe(true);
    expect(has(away, 2, 4, "hide")).toBe(true);
    expect(has(away, 8, 10, "hide")).toBe(true);
    expect(has(away, 15, 19, "em")).toBe(true);
    const inside = decorate(doc, 6);
    expect(inside.filter((f) => f[2] === "hide" && f[0] < 12)).toEqual([]);   // bold's marks are shown
    expect(has(inside, 15, 16, "hide")).toBe(true);                            // italic's are still hidden
  });

  it("shows only the text of a link, and the whole [text](url) while the cursor is in it", () => {
    const doc = "see [docs](https://x.dev) ok";
    const away = decorate(doc, 0);
    expect(has(away, 5, 9, "link")).toBe(true);
    expect(has(away, 4, 5, "hide")).toBe(true);     // "["
    expect(has(away, 9, 25, "hide")).toBe(true);    // "](https://x.dev)"
    expect(decorate(doc, 7).some((f) => f[2] === "hide")).toBe(false);
  });

  it("draws bullets, and checkboxes for tasks, whose state follows the text", () => {
    const list = decorate("- one\n- two", 20);
    expect(has(list, 0, 1, "bullet")).toBe(true);
    const tasks = decorate("- [ ] todo\n- [x] done", 99);
    expect(tasks.filter((f) => f[2] === "checkbox").length).toBe(2);
    expect(tasks.some((f) => f[2] === "taskdone")).toBe(true);
    expect(tasks.some((f) => f[2] === "bullet")).toBe(false);    // a task has no bullet
  });

  it("styles quotes and code blocks line by line, and hides the > mark", () => {
    const quote = decorate("> quoted\n\nplain", 14);
    expect(has(quote, 0, 0, "quote")).toBe(true);
    expect(has(quote, 0, 2, "hide")).toBe(true);
    const fence = decorate("```js\nlet a\n```\n\nafter", 20);
    expect(fence.filter((f) => f[2] === "codeline").length).toBe(3);
  });

  it("shows everything rendered when the editor has no focus", () => {
    const f = decorate("# Hi **there**", null);
    expect(f.filter((x) => x[2] === "hide").length).toBeGreaterThanOrEqual(3);
  });

  it("replaces a horizontal rule unless the cursor is on it", () => {
    expect(decorate("a\n\n---\n\nb", 0).some((f) => f[2] === "rule")).toBe(true);
    expect(decorate("a\n\n---\n\nb", 4).some((f) => f[2] === "rule")).toBe(false);
  });

  it("hides the backslash of an escape and draws an entity as its character", () => {
    expect(has(decorate("\\* not bold", 20), 0, 1, "hide")).toBe(true);
    const ent = decorate("Tom &amp; Jerry", 20);
    expect(ent.some((f) => f[2] === "EntityWidget")).toBe(true);
  });

  it("draws sub and superscripts, highlights, wiki links and footnote marks", () => {
    const f = decorate("H~2~O and mc^2^ ==hi== [[Note]] ref[^1]", 99);
    expect(has(f, 2, 3, "sub")).toBe(true);
    expect(has(f, 13, 14, "sup")).toBe(true);
    expect(f.some((x) => x[2] === "highlight")).toBe(true);
    expect(f.some((x) => x[2] === "wiki")).toBe(true);
    expect(f.some((x) => x[2] === "footref")).toBe(true);
  });

  it("draws a few inline html tags and leaves other html as dimmed source", () => {
    const f = decorate("<u>under</u> and <kbd>Ctrl</kbd>\n\n<div align=\"center\">\n\nx\n\n</div>", 999);
    expect(f.some((x) => x[2] === "u")).toBe(true);
    expect(f.some((x) => x[2] === "kbd")).toBe(true);
    expect(f.filter((x) => x[2] === "hide").length).toBeGreaterThanOrEqual(4);
  });

  it("strikes only the text of a done task, not the indent, and draws [text][ref] as its text", () => {
    const f = decorate("  - [x] done thing\n\n[GitHub][gh]\n\n[gh]: https://github.com", 999);
    expect(f.some((x) => x[2] === "taskdone" && x[0] > 2)).toBe(true);
    expect(has(f, 20, 21, "hide")).toBe(true);   // the opening [ of [GitHub][gh]
  });

  it("styles a callout and leaves the front matter alone", () => {
    const callout = decorate("> [!note] Title\n> body", 99);
    expect(has(callout, 2, 9, "hide")).toBe(true);   // "[!note]" is not shown
    const front = decorate("---\ntitle: x\n---\n\n# Head", 99);
    expect(front.some((f) => f[2] === "h1")).toBe(true);
    expect(front.some((f) => f[2] === "rule")).toBe(false);
  });

  it("draws a reference image from its definition, and leaves an unknown one as text", () => {
    const known = decorate("![A][p]\n\n[p]: https://x.test/a.png", 999);
    expect(known.some((f) => f[2] === "ImageWidget")).toBe(true);
    expect(decorate("![A][nope]\n\nx", 999).some((f) => f[2] === "ImageWidget")).toBe(false);
  });

  it("hides the syntax of footnotes and definition lists, and marks abbreviations", () => {
    const foot = decorate("a[^1]\n\n[^1]: note\n\nx", 999);
    expect(has(foot, 1, 3, "hide")).toBe(true);   // "[^" of the reference
    expect(has(foot, 7, 9, "hide")).toBe(true);   // "[^" of the definition
    expect(has(decorate("Term\n\n: meaning\n\nx", 999), 6, 8, "hide")).toBe(true);
    const abbr = decorate("*[HTML]: Markup\n\nHTML here", 999);
    expect(abbr.some((f) => f[0] === 17 && f[1] === 21)).toBe(true);
  });

  it("hides the ``` lines of a code block until the cursor is in it", () => {
    const doc = "```js\nconst a = 1;\n```\n\nx";
    const away = decorate(doc, 999);
    expect(away.some((f) => f[2] === "FenceWidget" && f[0] === 0)).toBe(true);
    expect(has(away, 19, 22, "hide")).toBe(true);
    expect(decorate(doc, 8).some((f) => f[2] === "FenceWidget")).toBe(false);
  });

  it("keeps only look-changing styles from a note's HTML", () => {
    expect(safeStyle("color: green; position: fixed; background-color: url(x)")).toBe("color: green");
  });


  it("drops the list indent of a code block, so the header sits on the first line", () => {
    const f = decorate("1. a\n\n   ```bash\n   npm i\n   ```\n\nx", 999);
    expect(f.some((x) => x[2] === "FenceWidget" && x[0] === 6)).toBe(true);   // from the start of the line
    expect(has(f, 17, 20, "hide")).toBe(true);                                // the code line's indent
  });
});
