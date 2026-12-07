// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { contentOrigin, namesUnder, useMarquee } from "./useMarquee";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A scroller with rows at fixed positions (happy-dom has no layout, so each row reports a rectangle). */
function scrollerWith(rows: Record<string, [number, number, number, number]>): HTMLElement {
  const root = document.createElement("div");
  for (const [name, [left, top, width, height]] of Object.entries(rows)) {
    const row = document.createElement("div");
    row.dataset.name = name;
    row.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });
    root.append(row);
  }
  return root;
}

describe("namesUnder", () => {
  const rows = scrollerWith({ a: [0, 0, 100, 30], b: [0, 30, 100, 30], c: [0, 60, 100, 30], d: [120, 0, 100, 30] });

  it("selects every row the band touches, even partly", () => {
    expect(namesUnder(rows, 10, 20, 50, 20)).toEqual(["a", "b"]);
    expect(namesUnder(rows, 0, 0, 300, 100)).toEqual(["a", "b", "c", "d"]);
  });

  it("selects nothing for a band on empty space", () => {
    expect(namesUnder(rows, 0, 200, 50, 40)).toEqual([]);
    expect(namesUnder(rows, 230, 0, 20, 20)).toEqual([]);
  });

  it("does not count a row the band only borders", () => {
    expect(namesUnder(rows, 0, 90, 100, 10)).toEqual([]);
  });
});

describe("contentOrigin", () => {
  it("starts at the padding box, so a border does not shift the band against the rows", () => {
    const el = document.createElement("div");
    el.getBoundingClientRect = () => ({ left: 100, top: 50, width: 300, height: 200, right: 400, bottom: 250, x: 100, y: 50, toJSON: () => ({}) });
    Object.defineProperty(el, "clientLeft", { value: 2 });
    Object.defineProperty(el, "clientTop", { value: 3 });
    el.scrollTop = 40;
    expect(contentOrigin(el)).toEqual({ x: 102, y: 13 });
  });
});

describe("useMarquee", () => {
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });

  function setup() {
    const el = document.createElement("div");
    el.getBoundingClientRect = () => rect(0, 0, 200, 200);
    for (const k of ["clientWidth", "clientHeight", "scrollWidth", "scrollHeight"]) Object.defineProperty(el, k, { value: 200 });
    for (const [i, n] of ["a", "b", "c"].entries()) {
      const row = document.createElement("div");
      row.dataset.name = n;
      row.getBoundingClientRect = () => rect(0, i * 30, 200, 30);
      el.append(row);
    }
    document.body.append(el);
    const calls: string[][] = [];
    const ref = { current: el };
    const bandEl = document.createElement("div");
    el.append(bandEl);
    const band = { current: bandEl };
    function Probe() { useMarquee(ref, band, () => new Set(), (names) => calls.push(names)); return null; }
    const host = document.createElement("div");
    const root = createRoot(host);
    return { el, calls, bandEl, mount: () => act(async () => { root.render(createElement(Probe)); }) };
  }
  const fire = (target: EventTarget, type: string, x: number, y: number) =>
    act(async () => { target.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true })); });

  it("selects a row as soon as the band touches it, and reports a changed selection once", async () => {
    vi.stubGlobal("requestAnimationFrame", () => 0); // the auto-scroll loop isn't under test
    const { el, calls, bandEl, mount } = setup();
    await mount();
    await fire(el, "pointerdown", 100, 150);
    await fire(window, "pointermove", 100, 130);
    expect(calls.at(-1)).toEqual([]);
    await fire(window, "pointermove", 100, 85);    // row c spans y 60-90: touched by 5px only
    expect(calls.at(-1)).toEqual(["c"]);
    const n = calls.length;
    await fire(window, "pointermove", 100, 84);    // same names: no new report
    expect(calls.length).toBe(n);
    expect(bandEl.style.top).toBe("84px");
    expect(bandEl.style.height).toBe("66px");
    await fire(window, "pointermove", 100, 55);
    expect(calls.at(-1)).toEqual(["b", "c"]);
    await fire(window, "pointerup", 100, 55);
    expect(bandEl.style.display).toBe("none");
    el.remove();
    vi.unstubAllGlobals();
  });
});
