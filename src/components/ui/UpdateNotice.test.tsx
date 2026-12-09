// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

let state = { status: "uptodate", version: null as string | null, dialogOpen: false };
const listeners = new Set<() => void>();
const openDialog = vi.fn();
const download = vi.fn();
vi.mock("../../lib/updater", () => ({
  updater: {
    getState: () => state, subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    openDialog: () => openDialog(), download: (o: unknown) => download(o),
  },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { UpdateNotice, UPDATE_LATER_MS } = await import("./UpdateNotice");
const { NOTICE_MIN_UPTIME_MS } = await import("../../lib/updateSchedule");
const set = (next: Partial<typeof state>) => act(async () => { state = { ...state, ...next }; listeners.forEach((l) => l()); });
const card = () => document.querySelector("[data-update-notice]");
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

let focused = true;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  openDialog.mockClear();
  download.mockClear();
  state = { status: "uptodate", version: null, dialogOpen: false };
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const mount = async () => { await act(async () => { root.render(<UpdateNotice />); }); };

it("waits until the app has been open a while, so it never greets a launch", async () => {
  await mount();
  await set({ status: "available", version: "9.0.0" });
  expect(card()).toBeNull();
  await wait(NOTICE_MIN_UPTIME_MS + 100);
  expect(card()?.textContent).toContain("Update available");
  expect(card()?.textContent).toContain("new version 9.0.0");
  // Below every dialog backdrop (z-50 and up), so it can't be clicked over one.
  expect(Number(/z-\[(\d+)\]/.exec(card()!.className)![1])).toBeLessThan(50);
});

it("downloads in the background from the card, then gets out of the way", async () => {
  await mount();
  await wait(NOTICE_MIN_UPTIME_MS + 100);
  await set({ status: "available", version: "9.0.0" });
  await act(async () => { button("Download").click(); });
  expect(download).toHaveBeenCalledWith({ byUser: true });
  await set({ status: "downloading" });
  expect(card()).toBeNull(); // the ring in the top bar shows the progress now
});

it("opens the notes from What's new, and hides while the dialog is open", async () => {
  await mount();
  await wait(NOTICE_MIN_UPTIME_MS + 100);
  await set({ status: "available", version: "9.0.0" });
  await act(async () => { button("What's new").click(); });
  expect(openDialog).toHaveBeenCalledTimes(1);
  await set({ dialogOpen: true });
  expect(card()).toBeNull();
});

it("says restart, not update, once the update is already downloaded", async () => {
  await mount();
  await wait(NOTICE_MIN_UPTIME_MS + 100);
  await set({ status: "staged", version: "9.2.0" });
  expect(card()?.textContent).toContain("Restart to update");
  expect(card()?.textContent).toContain("Downloaded and ready");
  expect(button("Download")).toBeUndefined();
  await act(async () => { button("Restart to update").click(); });
  expect(openDialog).toHaveBeenCalledTimes(1);
});

it("waits for a calm moment: the window in front and no dialog open over the app", async () => {
  await mount();
  await wait(NOTICE_MIN_UPTIME_MS + 100);
  focused = false;
  await act(async () => { window.dispatchEvent(new Event("blur")); });
  await set({ status: "available", version: "9.0.0" });
  expect(card()).toBeNull();
  focused = true;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(card()).toBeTruthy();
  const modal = document.createElement("div");
  modal.setAttribute("aria-modal", "true");
  await act(async () => { document.body.appendChild(modal); });
  await act(async () => { await Promise.resolve(); });
  expect(card()).toBeNull();
  await act(async () => { modal.remove(); });
  await act(async () => { await Promise.resolve(); });
  expect(card()).toBeTruthy();
});

it("Later puts it away for a day for that version, even after a restart; a newer version asks at once", async () => {
  await mount();
  await wait(NOTICE_MIN_UPTIME_MS + 100);
  await set({ status: "available", version: "9.0.0" });
  await act(async () => { button("Later").click(); });
  expect(card()).toBeNull();

  // The app is restarted: the same version stays away.
  act(() => root.unmount());
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await mount();
  await wait(NOTICE_MIN_UPTIME_MS + 100);
  expect(card()).toBeNull();

  await wait(UPDATE_LATER_MS);
  expect(card()).toBeTruthy();
  await act(async () => { button("Later").click(); });
  await set({ version: "9.1.0" });
  expect(card()?.textContent).toContain("9.1.0");
});
