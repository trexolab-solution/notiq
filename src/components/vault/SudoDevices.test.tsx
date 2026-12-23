// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { SudoDevices } = await import("./SudoDevices");
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

afterEach(() => { document.body.innerHTML = ""; invoke.mockReset(); });

describe("SudoDevices", () => {
  it("lets a computer that isn't listed ask to be added", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_devices" ? [{ key: "k", name: "desk", code: "aaaa", this: false }] : ""));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoDevices path="a.ssh" code="bbbb" />); });
    const details = document.querySelector("details") as HTMLDetailsElement;
    await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
    await flush();
    expect(document.body.textContent).toContain("desk");
    const ask = [...document.querySelectorAll("button")].find((b) => b.textContent === "Ask to add this computer") as HTMLButtonElement;
    await act(async () => { ask.click(); });
    expect(invoke).toHaveBeenCalledWith("sudo_device_change", { path: "a.ssh", remove: null });
    await act(async () => { root.unmount(); });
  });
});
