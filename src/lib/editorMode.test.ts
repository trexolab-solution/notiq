import { describe, expect, it } from "vitest";
import { toEditorMode } from "./editorMode";

describe("toEditorMode", () => {
  it("keeps the modes that exist and opens the removed ones in Live", () => {
    expect(["markdown", "preview", "live"].map(toEditorMode)).toEqual(["markdown", "preview", "live"]);
    expect(["split", "rich", "", null, undefined].map(toEditorMode)).toEqual(["live", "live", "live", "live", "live"]);
  });
});
