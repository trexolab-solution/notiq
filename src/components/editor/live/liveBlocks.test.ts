// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { DisplayMathWidget, HtmlWidget, TableWidget, blockDecorations, frontmatterEnd, splitRow } from "./liveBlocks";

const state = (doc: string, cursor = doc.length) => {
  const s = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })], selection: EditorSelection.cursor(cursor) });
  ensureSyntaxTree(s, doc.length, 5000);
  return s;
};
const widgets = (s: EditorState) => { const w: object[] = []; blockDecorations(s).between(0, s.doc.length, (_f, _t, v) => { w.push(v.spec.widget); }); return w; };

describe("live blocks", () => {
  it("finds where the front matter ends", () => {
    expect(frontmatterEnd(state("---\ntitle: x\n---\n\ntext"))).toBe(16);
    expect(frontmatterEnd(state("# Title\n---\n"))).toBe(0);
    expect(frontmatterEnd(state("---\nnever closed"))).toBe(0);
  });

  it("splits table rows into cells, keeping an escaped pipe", () => {
    expect(splitRow("| a | b | c |")).toEqual(["a", "b", "c"]);
    expect(splitRow("| A \\| B | x |")).toEqual(["A | B", "x"]);
  });

  it("draws a table as a table until the cursor is in it", () => {
    const doc = "text\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\nafter";
    expect(widgets(state(doc, doc.length)).some((w) => w instanceof TableWidget)).toBe(true);
    expect(widgets(state(doc, doc.indexOf("| 1"))).length).toBe(0);
  });

  it("draws $$ blocks as math, but not inside a code block", () => {
    const doc = "a\n\n$$\nx^2\n$$\n\nb";
    expect(widgets(state(doc, 0)).some((w) => w instanceof DisplayMathWidget)).toBe(true);
    const code = "```\n$$\nx\n$$\n```";
    expect(widgets(state(code, code.length + 0)).length).toBe(0);
  });

  it("renders the table cells with inline markdown", () => {
    const el = new TableWidget("| h |\n|---|\n| **b** |").toDOM();
    expect(el.querySelector("td")?.textContent).toBe("b");
    expect(el.querySelectorAll("th").length).toBe(1);
  });

  it("draws a div or details block as one piece of sanitised HTML", () => {
    const doc = "a\n\n<div>\n\n**bold**\n\n</div>\n\nb";
    expect(widgets(state(doc, 0)).some((w) => w instanceof HtmlWidget)).toBe(true);
    expect(widgets(state(doc, doc.indexOf("**"))).length).toBe(0);
    // Sanitising itself is DOMPurify's job and needs a real browser DOM; here only the image addresses are checked.
    const el = new HtmlWidget('<div><img src="a.png">hi</div>', (s) => "https://r.test/" + s).toDOM();
    expect(el.querySelector("img")?.getAttribute("src")).toBe("https://r.test/a.png");
  });

  it("takes a run of link definitions out whole, with the blank line above, until the cursor is in it", () => {
    const doc = "see [a][g]\n\n[g]: https://x.test\n\n[h]: https://y.test\n\nend";
    const ranges: [number, number][] = [];
    blockDecorations(state(doc)).between(0, doc.length, (f, t) => { ranges.push([f, t]); });
    expect(ranges).toEqual([[11, doc.indexOf("\n\nend")]]);
    expect(widgets(state(doc, doc.indexOf("https"))).length).toBe(0);
  });
});
