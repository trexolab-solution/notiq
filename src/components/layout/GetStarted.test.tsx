// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
const openGuide = vi.fn();
vi.mock("../../lib/extensionGuide", () => ({ extensionGuide: { open: () => openGuide() } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { GetStarted, OPEN_GET_STARTED } = await import("./GetStarted");
const { markSteps } = await import("../../lib/onboarding");

let host: HTMLDivElement;
let root: Root;
const btn = () => host.querySelector<HTMLButtonElement>("[data-get-started]");
const panel = () => document.querySelector("[data-get-started-panel]");

beforeEach(() => { localStorage.clear(); host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("GetStarted", () => {
  it("shows progress, opens the checklist, and a step's button takes you there", async () => {
    markSteps(["vault", "login"]);
    await act(async () => { root.render(<GetStarted />); });
    expect(btn()?.textContent).toBe("Get started 2/7");
    await act(async () => { btn()!.click(); });
    expect(panel()?.querySelectorAll("[data-done]")).toHaveLength(2);
    expect(panel()?.textContent).toContain("next: add an ssh server");
    await act(async () => { panel()!.querySelector<HTMLButtonElement>('[data-step="extension"]')!.click(); });
    expect(openGuide).toHaveBeenCalled();
    expect(panel()).toBeNull();
  });

  it("goes away when hidden or complete, and comes back from the command", async () => {
    await act(async () => { root.render(<GetStarted />); });
    await act(async () => { btn()!.click(); });
    await act(async () => { [...panel()!.querySelectorAll("button")].find((b) => b.textContent === "Hide this checklist")!.click(); });
    expect(btn()).toBeNull();
    await act(async () => { window.dispatchEvent(new Event(OPEN_GET_STARTED)); });
    expect(panel()).toBeTruthy();
    await act(async () => { markSteps(["vault", "login", "server", "extension", "sync", "backup", "switcher"]); });
    expect(panel()?.textContent).toContain("You're all set");
  });
});
