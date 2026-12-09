// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

type S = { status: string; version: string | null; notes: string | null; progress: number; error: string | null; dialogOpen: boolean; background: boolean; byUser: boolean; date: null };
let state: S;
const listeners = new Set<() => void>();
const fns = { download: vi.fn(), install: vi.fn(), closeDialog: vi.fn(), relaunchApp: vi.fn() };
vi.mock("../../lib/updater", () => ({
  updater: {
    getState: () => state, subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    download: (o: unknown) => fns.download(o), install: () => fns.install(), closeDialog: () => fns.closeDialog(), relaunchApp: () => fns.relaunchApp(),
  },
}));
const openUrl = vi.fn(async (_u: string) => {});
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (u: string) => openUrl(u) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { UpdateDialog } = await import("./UpdateDialog");
const NOTES = "Tunnels can now stay open.\n\n- **Keep open on lock:** a switch in the tunnel window.\n- Fixed: a `scroll bar`. See [the site](https://example.com/x).\n- <script>alert(1)</script>![pic](https://example.com/p.png)\n\n---\n\nDownload the installer for your platform below.";
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
let root: Root;

beforeEach(() => {
  state = { status: "available", version: "9.0.0", notes: NOTES, progress: 0, error: null, dialogOpen: true, background: false, byUser: false, date: null };
  Object.values(fns).forEach((f) => f.mockClear());
  openUrl.mockClear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; });
const show = async (next: Partial<S> = {}) => { state = { ...state, ...next }; await act(async () => { root.render(<UpdateDialog />); listeners.forEach((l) => l()); }); };

it("shows the release note as markdown: bold, code, lists and links, never HTML or images, and not the download help", async () => {
  await show();
  const notes = document.querySelector('[data-testid="update-notes"]')!;
  expect(notes.querySelector("strong")?.textContent).toBe("Keep open on lock:");
  expect(notes.querySelector("code")?.textContent).toBe("scroll bar");
  expect(notes.querySelectorAll("li")).toHaveLength(3);
  expect(notes.querySelector("script")).toBeNull();
  expect(notes.querySelector("img")).toBeNull();
  expect(notes.textContent).not.toContain("Download the installer");
  await act(async () => { notes.querySelector("a")!.click(); });
  expect(openUrl).toHaveBeenCalledWith("https://example.com/x");
});

it("does not follow links that are not web pages", async () => {
  await show({ notes: "Hi [bad](javascript:alert(1)) and [file](file:///c:/x)." });
  const links = [...document.querySelectorAll('[data-testid="update-notes"] a')] as HTMLAnchorElement[];
  for (const a of links) await act(async () => { a.click(); });
  expect(openUrl).not.toHaveBeenCalled();
});

it("downloads in the background from the dialog and closes it, with no install inside the dialog", async () => {
  await show();
  expect(button("Install & Restart")).toBeUndefined();
  await act(async () => { button("Download update")!.click(); });
  expect(fns.download).toHaveBeenCalledWith({ byUser: true });
  expect(fns.closeDialog).toHaveBeenCalledTimes(1);
});

it("while it downloads, shows the progress as a view of the background download, and can be closed", async () => {
  await show({ status: "downloading", progress: 0.42, byUser: true });
  expect(document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("42");
  expect(document.querySelector('[data-testid="update-background-note"]')?.textContent).toContain("background");
  expect(button("Download update")).toBeUndefined();
  await act(async () => { button("Close")!.click(); });
  expect(fns.closeDialog).toHaveBeenCalled();
});

it("once downloaded, restarts to install; a failed install keeps the update and says why", async () => {
  await show({ status: "staged", progress: 1 });
  expect(document.querySelector('[data-testid="update-restart-note"]')).toBeTruthy();
  await act(async () => { button("Restart to update")!.click(); });
  expect(fns.install).toHaveBeenCalledTimes(1);
  await show({ error: "Update signature couldn't be verified." });
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("signature");
  expect(button("Try again")).toBeTruthy();
});

it("says why a download failed and offers to try again", async () => {
  await show({ error: "Couldn't reach the update server — check your internet connection." });
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("internet connection");
  await act(async () => { button("Try again")!.click(); });
  expect(fns.download).toHaveBeenCalledWith({ byUser: true });
});
