// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installGlobalTooltips, splitShortcut } from "./globalTooltip";
import { tooltipRuntime } from "./tooltipLogic";

let uninstall: () => void;
beforeEach(() => { vi.useFakeTimers(); tooltipRuntime.reset(); uninstall = installGlobalTooltips(); });
afterEach(() => { uninstall(); document.body.innerHTML = ""; vi.useRealTimers(); });

const over = (el: Element) => el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
const out = (el: Element, to: Element | null = null) => el.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: to }));
const tip = () => document.querySelector('[role="tooltip"]');

describe("global tooltips", () => {
  it("shows the title itself after a delay, with the keys apart, and gives it back on leaving", () => {
    document.body.innerHTML = '<div title="outer"><button title="Match case (Alt+C)"><svg></svg></button></div>';
    const b = document.querySelector("button")!;
    over(b);
    expect(b.hasAttribute("title")).toBe(false);
    expect(document.querySelector("div")!.hasAttribute("title")).toBe(false);   // no native one from the parent
    expect(b.getAttribute("aria-label")).toBe("Match case (Alt+C)");
    expect(tip()).toBeNull();
    vi.advanceTimersByTime(600);
    expect(tip()!.querySelector(".app-tooltip-label")!.textContent).toBe("Match case");
    expect([...tip()!.querySelectorAll("kbd")].map((k) => k.textContent)).toEqual(["Alt", "C"]);
    out(b);
    expect(tip()).toBeNull();
    expect(b.getAttribute("title")).toBe("Match case (Alt+C)");
    expect(b.hasAttribute("aria-label")).toBe(false);
    expect(document.querySelector("div")!.getAttribute("title")).toBe("outer");
  });

  it("follows a title that changes, and goes away on a click", async () => {
    document.body.innerHTML = '<button title="Copy">c</button>';
    const b = document.querySelector("button")!;
    over(b);
    vi.advanceTimersByTime(600);
    b.title = "Copied";
    await vi.advanceTimersByTimeAsync(0);
    expect(tip()!.textContent).toBe("Copied");
    b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(tip()).toBeNull();
    out(b);
    expect(b.title).toBe("Copied");
  });

  it("leaves brackets that are not keys in the label", () => {
    expect(splitShortcut("Size (in MB)")).toEqual({ label: "Size (in MB)", shortcut: "" });
    expect(splitShortcut("Find (Ctrl+F)")).toEqual({ label: "Find", shortcut: "Ctrl+F" });
  });
});
