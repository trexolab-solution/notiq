// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { headingPos, linkAt } from "./liveLinkTooltip";

const url = (doc: string, at: string) => {
  const s = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(s, doc.length, 5000);
  return linkAt(s, doc.indexOf(at) + 1)?.url ?? null;
};

describe("linkAt", () => {
  it("finds the address of inline, reference, angle and bare links", () => {
    expect(url("[Git](https://a.test) x", "Git")).toBe("https://a.test");
    expect(url("see [Hub][h] here\n\n[h]: https://b.test \"B\"", "Hub")).toBe("https://b.test");
    expect(url("<https://c.test>", "https")).toBe("https://c.test");
    expect(url("go to https://d.test now", "https")).toBe("https://d.test");
  });
  it("is nothing on plain text or an unknown label", () => {
    expect(url("plain words", "words")).toBeNull();
    expect(url("[x][nope]", "x")).toBeNull();
  });

  it("gives a linked image its link's address, and a plain image none", () => {
    expect(url("[![i](https://img.test/a.png)](https://e.test)", "i](")).toBe("https://e.test");
    expect(url("![i](https://img.test/a.png)", "i](")).toBeNull();
  });
  it("finds the heading a #slug points at", () => {
    const s = EditorState.create({ doc: "x\n## My Title!\ny" });
    expect(headingPos(s, "my-title")).toBe(2);
    expect(headingPos(s, "none")).toBe(-1);
  });
});
