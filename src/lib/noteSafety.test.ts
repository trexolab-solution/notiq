import { describe, expect, it } from "vitest";
import { rehypeNoteSafety, safeStyle } from "./noteSafety";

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
});
