import { useEffect, useRef, type RefObject } from "react";

/** The rubber band being drawn, in the scroller's content coordinates (it scrolls with the rows). */
export interface MarqueeBox { x: number; y: number; w: number; h: number }

/** Smallest drag (px) that counts as drawing a band rather than a click on empty space. */
const THRESHOLD = 4;
/** Within this distance (px) of the top / bottom edge the list scrolls while the band is dragged. */
const EDGE = 28;
const SCROLL_STEP = 14;

/**
 * Where the scroller's content (and so the band, which is absolutely positioned in it) begins on screen: the top-left
 * of its padding box, scrolled. `getBoundingClientRect` is the border box, so a border would shift every hit-test.
 */
export function contentOrigin(el: HTMLElement): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: r.left + el.clientLeft - el.scrollLeft, y: r.top + el.clientTop - el.scrollTop };
}

/** The rows or tiles (`[data-name]`) a band, given in client coordinates, touches. */
export function namesUnder(scroller: HTMLElement, left: number, top: number, width: number, height: number): string[] {
  const names: string[] = [];
  scroller.querySelectorAll<HTMLElement>("[data-name]").forEach((n) => {
    const b = n.getBoundingClientRect();
    if (b.right > left && b.left < left + width && b.bottom > top && b.top < top + height && n.dataset.name) names.push(n.dataset.name);
  });
  return names;
}

/**
 * Click-and-drag selection on the empty space of a file list or grid, like a desktop file manager: a translucent band
 * is drawn and whatever it touches is selected (Ctrl / Cmd / Shift adds to the selection), and the list scrolls when
 * the pointer nears its top or bottom edge. A plain click on empty space clears the selection. Presses on a row,
 * button or the scrollbar are left alone, so dragging an item still moves it.
 *
 * `onChange(names, additive, base)`: `base` is the selection when the drag began (for the additive case).
 */
export function useMarquee(
  scroller: RefObject<HTMLElement | null>,
  band: RefObject<HTMLElement | null>,
  getSelected: () => ReadonlySet<string>,
  onChange: (names: string[], additive: boolean, base: ReadonlySet<string>) => void,
): void {
  const change = useRef(onChange);
  change.current = onChange;
  const selected = useRef(getSelected);
  selected.current = getSelected;

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest("[data-name], button, a, input, textarea")) return;
      const r0 = el.getBoundingClientRect();
      if (e.clientX >= r0.left + el.clientLeft + el.clientWidth || e.clientY >= r0.top + el.clientTop + el.clientHeight) return; // the scrollbar
      const additive = e.ctrlKey || e.metaKey || e.shiftKey;
      const base = new Set(selected.current());
      const o0 = contentOrigin(el);
      const startX = e.clientX - o0.x;
      const startY = e.clientY - o0.y;
      let px = e.clientX, py = e.clientY, active = false, raf = 0, last: string | null = null;

      const apply = () => {
        const o = contentOrigin(el);
        const cx = Math.max(0, Math.min(el.scrollWidth, px - o.x));
        const cy = Math.max(0, Math.min(el.scrollHeight, py - o.y));
        const x = Math.min(startX, cx), y = Math.min(startY, cy), w = Math.abs(cx - startX), h = Math.abs(cy - startY);
        draw(band.current, { x, y, w, h });
        const names = namesUnder(el, o.x + x, o.y + y, w, h);
        // Only a changed selection re-renders the list: one render per pointer move would make it trail the band.
        const key = names.join("\n");
        if (key === last) return;
        last = key;
        change.current(names, additive, base);
      };
      const tick = () => {
        const r = el.getBoundingClientRect();
        if (py < r.top + EDGE) el.scrollTop -= SCROLL_STEP;
        else if (py > r.bottom - EDGE) el.scrollTop += SCROLL_STEP;
        apply();
        raf = requestAnimationFrame(tick);
      };
      const move = (m: PointerEvent) => {
        px = m.clientX; py = m.clientY;
        if (!active && Math.hypot(px - e.clientX, py - e.clientY) >= THRESHOLD) {
          active = true;
          document.body.style.userSelect = "none";
          raf = requestAnimationFrame(tick);
        }
        if (active) apply(); // at once, not on the next frame: the selection keeps up with the band
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        cancelAnimationFrame(raf);
        document.body.style.userSelect = "";
        draw(band.current, null);
        if (!active && !additive) change.current([], false, base); // a plain click on empty space clears
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    };
    el.addEventListener("pointerdown", down);
    return () => el.removeEventListener("pointerdown", down);
  }, [scroller, band]);
}

/**
 * Moves (or hides) the band element directly, without React: a re-render of every row on each frame of the drag
 * made the selection trail the band, so an item seemed to need covering almost whole before it was picked.
 */
function draw(el: HTMLElement | null, b: MarqueeBox | null) {
  if (!el) return;
  if (!b) { el.style.display = "none"; return; }
  Object.assign(el.style, { display: "block", left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
}

/** Classes for the band element: put it, initially hidden, inside the scroller (which must be `position: relative`). */
export const MARQUEE_CLASS = "absolute z-10 pointer-events-none rounded-[2px] border border-[var(--color-primary)]/70 bg-[var(--color-primary)]/15";
