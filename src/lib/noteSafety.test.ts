// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { rehypeNoteSafety, safeStyle } from "./noteSafety";
import { TableWidget } from "../components/editor/live/liveBlocks";

describe("note safety", () => {
  it("keeps only looks in a style", () => {
    expect(safeStyle("color: red; font-size:0; position:fixed; background:url(//x)")).toBe("color: red");
  });

  it("makes a code block plain text, so nothing in it is hidden", () => {
    const span = { type: "element", tagName: "span", properties: { style: "font-size:0" }, children: [{ type: "text", value: "; hidden" }] };
    const code = { type: "element", tagName: "code", properties: {}, children: [{ type: "text", value: "shown" }, span] };
    const tree = { type: "root", children: [{ type: "element", tagName: "pre", properties: {}, children: [code] }] };
    rehypeNoteSafety()(tree);
    expect(code.children).toEqual([{ type: "text", value: "shown; hidden" }]);
  });

  it("keeps a table cell from restyling the page", () => {
    const el = new TableWidget('| h |\n|---|\n| hi <style>body{color:red}</style> <form><input></form> <b style="position:fixed;color:red" class="fixed">b</b> |').toDOM();
    const b = el.querySelector("b")!;
    expect(b.style.position).toBe("");
    expect(b.className).toBe("");
  });
});
