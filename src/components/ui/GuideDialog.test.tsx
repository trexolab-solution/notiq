// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const openUrl = vi.fn(async (_u: string) => {});
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (u: string) => openUrl(u) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { GuideDialog, captionOf } = await import("./GuideDialog");
const { guideDialog } = await import("../../lib/guideDialog");
const { guideDone, resetGuideProgress } = await import("../../lib/guideProgress");
const { GUIDE_CHAPTERS, GUIDE_GROUPS } = await import("../../config/guide");

let host: HTMLDivElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const byText = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const dialog = () => document.querySelector('[data-testid="guide"]');
const barTitle = () => document.querySelector(".gd-bar-title h3")?.textContent;
const stepText = () => document.querySelector(".gd-text")?.textContent;
const hot = () => document.querySelector(".gd-map [data-hot]")?.getAttribute("data-spot");
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const card = (id: string) => document.querySelectorAll<HTMLButtonElement>(".gd-card")[GUIDE_CHAPTERS.findIndex((c) => c.id === id)];
const chapter = (id: string) => GUIDE_CHAPTERS.find((c) => c.id === id)!;

beforeEach(async () => {
  localStorage.clear();
  openUrl.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<GuideDialog />); });
});

afterEach(async () => {
  act(() => guideDialog.close());
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  resetGuideProgress();
});

describe("GuideDialog list of chapters", () => {
  it("is closed until opened, then lists every chapter under its group, with a way to start", async () => {
    expect(dialog()).toBeNull();
    await act(async () => guideDialog.open());
    expect(dialog()).toBeTruthy();
    expect(document.querySelectorAll(".gd-card")).toHaveLength(GUIDE_CHAPTERS.length);
    expect(document.querySelectorAll(".gd-group")).toHaveLength(GUIDE_GROUPS.length);
    expect(byText(`Start: ${GUIDE_CHAPTERS[0].title}`)).toBeTruthy();
    expect(document.body.textContent).toContain(`0 of ${GUIDE_CHAPTERS.length} chapters done`);
  });

  it("opens at the chapter asked for, and goes back to the list", async () => {
    await act(async () => guideDialog.open("tunnel"));
    expect(barTitle()).toBe(chapter("tunnel").title);
    await click(byText("All chapters"));
    expect(document.querySelectorAll(".gd-card")).toHaveLength(GUIDE_CHAPTERS.length);
  });
});

describe("GuideDialog chapter", () => {
  it("shows one step open at a time, lights its spot and names it on the picture", async () => {
    await act(async () => guideDialog.open());
    await click(card("sync"));
    const c = chapter("sync");
    expect(barTitle()).toBe(c.title);
    expect(document.querySelectorAll(".gd-stepitem")).toHaveLength(c.steps.length);
    expect(document.querySelectorAll(".gd-stepbody")).toHaveLength(1);
    expect(stepText()).toBe(c.steps[0].text);
    expect(hot()).toBe(c.steps[0].spot);
    expect(document.querySelector(".gd-map")!.getAttribute("aria-hidden")).toBe("true");
    expect(document.body.textContent).toContain(`Step 1 of ${c.steps.length}`);
  });

  it("moves by button, by clicking a step and by arrow key, and ticks the steps behind it", async () => {
    await act(async () => guideDialog.open("own-terminal"));
    const c = chapter("own-terminal");
    await click(byText("Next"));
    expect(stepText()).toBe(c.steps[1].text);
    expect(hot()).toBe(c.steps[1].spot);
    expect(document.querySelectorAll('.gd-stepitem[data-state="done"]')).toHaveLength(1);
    await click(byText("Back"));
    expect(stepText()).toBe(c.steps[0].text);
    await click(document.querySelectorAll(".gd-stepbtn")[2]);
    expect(stepText()).toBe(c.steps[2].text);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); });
    expect(stepText()).toBe(c.steps[1].text);
  });

  it("does not move by itself", async () => {
    vi.useFakeTimers();
    try {
      await act(async () => guideDialog.open("editor"));
      await act(async () => { vi.advanceTimersByTime(60_000); });
      expect(stepText()).toBe(GUIDE_CHAPTERS[0].steps[0].text);
    } finally { vi.useRealTimers(); }
  });

  it("marks a chapter done on its last step and offers the next chapter", async () => {
    await act(async () => guideDialog.open("vault"));
    const vault = chapter("vault");
    expect(guideDone().has("vault")).toBe(false);
    await click(document.querySelectorAll(".gd-stepbtn")[vault.steps.length - 1]);
    expect(guideDone().has("vault")).toBe(true);
    const next = GUIDE_CHAPTERS[GUIDE_CHAPTERS.indexOf(vault) + 1];
    await click(byText(`Next: ${next.title}`));
    expect(barTitle()).toBe(next.title);
    await click(byText("All chapters"));
    expect(card("vault").hasAttribute("data-done")).toBe(true);
    expect(document.body.textContent).toContain(`1 of ${GUIDE_CHAPTERS.length} chapters done`);
  });

  it("runs a step's button: a link opens in the browser, Settings closes the Guide first", async () => {
    await act(async () => guideDialog.open("phone"));
    const apk = chapter("phone").steps.find((s) => s.action?.kind === "url")!;
    await click(document.querySelectorAll(".gd-stepbtn")[chapter("phone").steps.indexOf(apk)]);
    await click(byText(apk.action!.label));
    expect(openUrl).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\//));
    expect(dialog()).toBeTruthy();

    const seen: unknown[] = [];
    const on = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener("app:open-settings", on);
    act(() => guideDialog.close());
    await act(async () => guideDialog.open("ai"));
    const ai = chapter("ai").steps.find((s) => s.action?.kind === "settings")!;
    await click(document.querySelectorAll(".gd-stepbtn")[chapter("ai").steps.indexOf(ai)]);
    await click(byText(ai.action!.label));
    expect(seen).toHaveLength(1);
    expect(dialog()).toBeNull();
    window.removeEventListener("app:open-settings", on);
  });

  it("stays open when you click outside it, and closes with Close", async () => {
    await act(async () => guideDialog.open());
    const scrim = dialog()!.parentElement!;
    await act(async () => { scrim.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(dialog()).toBeTruthy();
    await click(byText("Close"));
    expect(dialog()).toBeNull();
  });
});

describe("captionOf", () => {
  it("names the last part of a path, and nothing for Anywhere", () => {
    expect(captionOf("Title bar → cloud button")).toBe("cloud button");
    expect(captionOf("Notiq window")).toBe("Notiq window");
    expect(captionOf("Anywhere")).toBeUndefined();
  });
});
