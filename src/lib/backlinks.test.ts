import { describe, expect, it } from "vitest";
import { findBacklinks, linkTargets, snippetOf, withoutCode } from "./backlinks";

const src = (id: string, title: string, content: string) => ({ id, title, content });

describe("backlinks", () => {
  it("finds wiki and Markdown links, not those in code or to the web", () => {
    const md = [
      "See [[Project Plan]] and [[ideas|my ideas]] and [[Road-map#Q1]].",
      "Also [the notes](Meeting_notes.md) and [site](https://x.com) and [top](#top) and [srv](ssh://web).",
      "```", "[[In Code]]", "```", "Inline `[[Not Either]]` here.",
    ].join("\n");
    expect(linkTargets(md).sort()).toEqual(["ideas", "meeting notes", "project plan", "road map"]);
    expect(withoutCode("a\n```\nx\n```\nb").split("\n")).toHaveLength(5);
  });

  it("lists the notes linking to a title, most links first, never the note itself", () => {
    const sources = [
      src("a", "Alpha", "Intro\n- see [[Project plan]] for **details**\nand [[project-plan]] again"),
      src("b", "Beta", "Link: [plan](docs/Project%20Plan.md)"),
      src("c", "Gamma", "No links, only Project Plan mentioned"),
      src("self", "Project Plan", "[[Project Plan]]"),
      src("d", "Delta", "```\n[[Project Plan]]\n```"),
    ];
    expect(findBacklinks("Project Plan.md", "self", sources)).toEqual([
      { id: "a", title: "Alpha", snippet: "see Project plan for details", count: 2 },
      { id: "b", title: "Beta", snippet: "Link: plan", count: 1 },
    ]);
    expect(findBacklinks("", "x", sources)).toEqual([]);
    expect(findBacklinks("100% done", "x", [src("e", "E", "[[100% done]]")])).toHaveLength(1);
  });

  it("makes a line readable", () => {
    expect(snippetOf("## [[A|label]] and ![img](x.png) *b*")).toBe("label and img b");
    expect(snippetOf("x".repeat(200))).toHaveLength(140);
  });
});
