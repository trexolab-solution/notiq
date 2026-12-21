// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { installReloadBlock, isReloadKey } from "./blockReload";

const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", { cancelable: true, bubbles: true, ...init });

describe("reload keys", () => {
  it("are F5, Ctrl+R and Ctrl+Shift+R, but not a plain R or Alt+F5", () => {
    expect(isReloadKey(key({ key: "F5" }))).toBe(true);
    expect(isReloadKey(key({ key: "F5", ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isReloadKey(key({ key: "r", ctrlKey: true }))).toBe(true);
    expect(isReloadKey(key({ key: "R", metaKey: true, shiftKey: true }))).toBe(true);
    expect(isReloadKey(key({ key: "r" }))).toBe(false);
    expect(isReloadKey(key({ key: "F5", altKey: true }))).toBe(false);
  });

  it("are cancelled while installed and free again after the undo", () => {
    const off = installReloadBlock();
    const e = key({ key: "F5" });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    const other = key({ key: "a" });
    window.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
    off();
    const again = key({ key: "F5" });
    window.dispatchEvent(again);
    expect(again.defaultPrevented).toBe(false);
  });
});
