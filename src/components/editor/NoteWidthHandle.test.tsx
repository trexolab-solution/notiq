// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { NoteWidthHandle } from "./NoteWidthHandle";
import { setNoteWidth } from "../../lib/noteWidth";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const width = () => document.documentElement.style.getPropertyValue("--note-width");
afterEach(() => { setNoteWidth(null); document.body.innerHTML = ""; });

describe("text width", () => {
  it("is remembered, never too narrow, and reset by a double click", () => {
    setNoteWidth(100);
    expect(width()).toBe("420px");
    document.documentElement.style.removeProperty("--note-width");

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => { root.render(<NoteWidthHandle fallback="820px" />); });
    expect(width()).toBe("420px");

    act(() => { host.querySelector(".note-width-handle")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    expect(width()).toBe("");
    expect(localStorage.getItem("pref:noteWidth")).toBeNull();
    act(() => { root.unmount(); });
  });
});
