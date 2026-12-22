// Every `title` in the app is shown by our own VS Code-style hover instead of the webview's native one.
// One delegated listener does it, so plain DOM, React, CodeMirror widgets and anything added later are covered.
//
// While the pointer (or keyboard focus) is on an element, its title and those of its ancestors are taken off
// (otherwise the native tooltip still appears) and put back when it leaves.

import { placeTooltip } from "./popoverPosition";
import { isFocusVisible, parseShortcut, tooltipRuntime } from "./tooltipLogic";

/** "Match case (Alt+C)" → the label and, apart, the keys. */
export function splitShortcut(title: string): { label: string; shortcut: string } {
  const m = /^([\s\S]*?)\s*\(((?:(?:Ctrl|Alt|Shift|Cmd|Meta)\+[^\s()]+|Enter|Escape|Esc|F\d{1,2})(?: (?:Ctrl|Alt|Shift)\+[^\s()]+)*)\)$/.exec(title);
  return m && m[1] ? { label: m[1], shortcut: m[2] } : { label: title, shortcut: "" };
}

interface Held { el: Element; title: string; addedLabel: boolean }

/** Larger than this, the tooltip goes by the pointer instead of under the element. */
const BIG = 240;

export function installGlobalTooltips(doc: Document = document): () => void {
  let held: Held[] = [];
  let anchor: Element | null = null;
  let tip: HTMLDivElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pointer = { x: 0, y: 0 };
  const win = doc.defaultView!;

  const hide = () => {
    clearTimeout(timer);
    if (!tip) return;
    tip.remove();
    tip = null;
    tooltipRuntime.hidden(hide);
  };

  const release = () => {
    observer.disconnect();
    hide();
    for (const h of held) {
      // Not if the app has set a new one meanwhile.
      if (!h.el.hasAttribute("title")) h.el.setAttribute("title", h.title);
      if (h.addedLabel) h.el.removeAttribute("aria-label");
    }
    held = [];
    anchor = null;
  };

  /** Takes the title off `el`, keeping it as the element's name for screen readers if it has no other. */
  const take = (el: Element) => {
    const title = el.getAttribute("title")!;
    el.removeAttribute("title");
    const addedLabel = !!title && !el.hasAttribute("aria-label") && !el.textContent?.trim();
    if (addedLabel) el.setAttribute("aria-label", title);
    const old = held.find((h) => h.el === el);
    if (old) { old.title = title; if (old.addedLabel) el.setAttribute("aria-label", title); }
    else held.push({ el, title, addedLabel });
  };

  const render = () => {
    const text = held.find((h) => h.el === anchor)?.title.trim();
    if (!tip || !anchor || !text) { hide(); return; }
    const { label, shortcut } = splitShortcut(text);
    const row = doc.createElement("div");
    row.className = "app-tooltip-row";
    const main = doc.createElement("span");
    main.className = "app-tooltip-label";
    main.textContent = label;
    row.append(main);
    if (shortcut) {
      const keys = doc.createElement("span");
      keys.className = "app-tooltip-keys";
      for (const chord of parseShortcut(shortcut)) {
        const c = doc.createElement("span");
        c.className = "app-tooltip-chord";
        chord.forEach((k, i) => {
          if (i) c.append(Object.assign(doc.createElement("span"), { className: "app-tooltip-kbd-sep", textContent: "+" }));
          c.append(Object.assign(doc.createElement("kbd"), { className: "app-tooltip-kbd", textContent: k }));
        });
        keys.append(c);
      }
      row.append(keys);
    }
    tip.replaceChildren(row);

    const r = anchor.getBoundingClientRect();
    const at = r.width > BIG || r.height > BIG / 3
      ? { top: pointer.y - 4, bottom: pointer.y + 16, left: pointer.x, right: pointer.x, width: 0, height: 20 }
      : r;
    const box = tip.getBoundingClientRect();
    const pos = placeTooltip(at, { width: box.width, height: box.height }, { width: win.innerWidth, height: win.innerHeight }, { placement: "bottom" });
    tip.style.top = `${pos.top}px`;
    tip.style.left = `${pos.left}px`;
    tip.className = `app-tooltip app-tooltip--global app-tooltip--${pos.placement}`;
  };

  const show = () => {
    if (!anchor?.isConnected) { release(); return; }
    if (!held.find((h) => h.el === anchor)?.title.trim()) return;
    tip = doc.createElement("div");
    tip.setAttribute("role", "tooltip");
    tip.className = "app-tooltip app-tooltip--global";
    Object.assign(tip.style, { position: "fixed", top: "0px", left: "0px", pointerEvents: "none" });
    doc.body.append(tip);
    tooltipRuntime.shown(hide);
    render();
  };

  // A title that changes while the pointer is there ("Copy" → "Copied") updates the tooltip.
  const observer = new win.MutationObserver((records) => {
    let changed = false;
    for (const r of records) {
      const el = r.target as Element;
      if (el.hasAttribute("title")) { take(el); changed = true; }
    }
    if (changed) { if (tip) render(); else { clearTimeout(timer); show(); } }
  });

  const enter = (target: Element) => {
    const el = target.closest("[title]");
    const found = el && el.tagName !== "IFRAME" ? el : null;
    // Still on the same element (or on something inside it without a title of its own).
    if (anchor && anchor.contains(target) && (!found || found === anchor || !anchor.contains(found))) return;
    release();
    if (!found) return;
    anchor = found;
    for (let p: Element | null = found; p; p = p.parentElement) if (p.hasAttribute("title") && p.tagName !== "IFRAME") take(p);
    for (const h of held) observer.observe(h.el, { attributes: true, attributeFilter: ["title"] });
    const wait = tooltipRuntime.delayFor();
    if (wait === 0) show(); else timer = setTimeout(show, wait);
  };

  const listeners: [EventTarget, string, (e: Event) => void][] = [
    [doc, "pointerover", (e) => { const p = e as PointerEvent; pointer = { x: p.clientX, y: p.clientY }; if (p.pointerType !== "touch") enter(p.target as Element); }],
    [doc, "pointermove", (e) => { const p = e as PointerEvent; if (!tip) pointer = { x: p.clientX, y: p.clientY }; }],
    [doc, "pointerout", (e) => {
      const to = (e as PointerEvent).relatedTarget as Node | null;
      if (anchor && (!to || !anchor.contains(to))) release();
    }],
    [doc, "focusin", (e) => { const t = e.target as Element; if (t.hasAttribute("title") && isFocusVisible(t)) enter(t); }],
    [doc, "focusout", (e) => { if (anchor === e.target) release(); }],
    // A click, a key or a scroll dismisses it until the pointer comes back.
    [doc, "pointerdown", hide], [doc, "keydown", hide], [doc, "scroll", hide], [doc, "contextmenu", hide], [doc, "wheel", hide],
    [win, "blur", release], [win, "resize", hide],
  ];
  for (const [t, name, fn] of listeners) t.addEventListener(name, fn, true);
  return () => {
    release();
    for (const [t, name, fn] of listeners) t.removeEventListener(name, fn, true);
  };
}
