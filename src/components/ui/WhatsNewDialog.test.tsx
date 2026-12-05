// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const openUrl = vi.fn(async (_u: string) => {});
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (u: string) => openUrl(u) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { WhatsNewDialog } = await import("./WhatsNewDialog");
const { whatsNewDialog } = await import("../../lib/whatsNewDialog");
const { WHATS_NEW_SLIDES, RELEASES_URL } = await import("../../config/whatsNew");

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const byText = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const dialog = () => document.querySelector('[data-testid="whats-new"]');
const title = () => document.querySelector(".wn-title")?.textContent;
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const key = (k: string) => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); });

beforeEach(async () => {
  openUrl.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<WhatsNewDialog />); });
});

afterEach(async () => {
  act(() => whatsNewDialog.close());
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

describe("WhatsNewDialog", () => {
  it("is closed until opened, then starts at the first slide with its picture", async () => {
    expect(dialog()).toBeNull();
    await act(async () => whatsNewDialog.open());
    expect(dialog()).toBeTruthy();
    expect(dialog()!.textContent).toContain("What's new in Notiq");
    expect(title()).toBe(WHATS_NEW_SLIDES[0].title);
    expect(document.querySelector(".wn-stage")!.getAttribute("aria-hidden")).toBe("true");
    expect(byText("Back")).toBeUndefined();
    expect(byText("Done")).toBeUndefined();
  });

  it("goes forward and back by button, by dot and by arrow key, and ends with Done", async () => {
    await act(async () => whatsNewDialog.open());
    await click(byText("Next"));
    expect(title()).toBe(WHATS_NEW_SLIDES[1].title);
    expect(byText("Back")).toBeTruthy();
    await click(byText("Back"));
    expect(title()).toBe(WHATS_NEW_SLIDES[0].title);
    await key("ArrowRight");
    await key("ArrowRight");
    expect(title()).toBe(WHATS_NEW_SLIDES[2].title);
    await key("ArrowLeft");
    expect(title()).toBe(WHATS_NEW_SLIDES[1].title);
    const dots = document.querySelectorAll<HTMLButtonElement>(".wn-dot");
    expect(dots).toHaveLength(WHATS_NEW_SLIDES.length);
    await click(dots[dots.length - 1]);
    expect(title()).toBe(WHATS_NEW_SLIDES[WHATS_NEW_SLIDES.length - 1].title);
    expect(byText("Next")).toBeUndefined();
    await key("ArrowRight");
    expect(title()).toBe(WHATS_NEW_SLIDES[WHATS_NEW_SLIDES.length - 1].title);
    await click(byText("Done"));
    expect(dialog()).toBeNull();
    expect(whatsNewDialog.isOpen()).toBe(false);
  });

  it("opens the full release notes from the last slide, and starts over the next time it opens", async () => {
    await act(async () => whatsNewDialog.open());
    await click(document.querySelectorAll<HTMLButtonElement>(".wn-dot")[WHATS_NEW_SLIDES.length - 1]);
    await click(byText("Release notes"));
    expect(openUrl).toHaveBeenCalledWith(RELEASES_URL);
    await act(async () => whatsNewDialog.close());
    await act(async () => whatsNewDialog.open());
    expect(title()).toBe(WHATS_NEW_SLIDES[0].title);
  });

  it("opens the Guide from the last slide and closes itself", async () => {
    const { guideDialog } = await import("../../lib/guideDialog");
    await act(async () => whatsNewDialog.open());
    await click(document.querySelectorAll<HTMLButtonElement>(".wn-dot")[WHATS_NEW_SLIDES.length - 1]);
    await click(byText("Open the Guide"));
    expect(guideDialog.isOpen()).toBe(true);
    expect(dialog()).toBeNull();
    act(() => guideDialog.close());
  });

  it("takes you to the setting a slide is about", async () => {
    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener("app:open-settings", on);
    await act(async () => whatsNewDialog.open());
    const withAction = WHATS_NEW_SLIDES.find((s) => s.action)!;
    await click(document.querySelectorAll<HTMLButtonElement>(".wn-dot")[WHATS_NEW_SLIDES.indexOf(withAction)]);
    await click(document.querySelector(".wn-link"));
    expect(seen).toEqual([{ section: withAction.action!.settings }]);
    expect(dialog()).toBeNull();
    window.removeEventListener("app:open-settings", on);
  });

  it("stays open when you click outside it, and closes with the × button", async () => {
    await act(async () => whatsNewDialog.open());
    const scrim = document.querySelector('[data-testid="whats-new"]')!.parentElement!;
    await act(async () => { scrim.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); scrim.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(dialog()).toBeTruthy();
    await click(document.querySelector('[data-testid="whats-new"] button[aria-label="Close"]'));
    expect(dialog()).toBeNull();
  });

  it("closes on Escape", async () => {
    await act(async () => whatsNewDialog.open());
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await flush();
    expect(dialog()).toBeNull();
  });
});
