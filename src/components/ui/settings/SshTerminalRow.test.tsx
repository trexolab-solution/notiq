// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const changed: (() => void)[] = [];
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, cb: () => void) => { if (name === "ssh-terminal:changed") changed.push(cb); return () => {}; },
}));
const toastError = vi.fn();
vi.mock("../../../lib/toast", () => ({ toast: { info: vi.fn(), error: (...a: unknown[]) => toastError(...a), success: vi.fn(), warning: vi.fn() } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { SshTerminalRow } = await import("./SshTerminalRow");

let host: HTMLDivElement;
let root: Root;
let overview = { available: true, enabled: true, count: 2 };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"]')!;

async function render() {
  await act(async () => { root.render(<SshTerminalRow />); });
  await flush();
}

beforeEach(() => {
  overview = { available: true, enabled: true, count: 2 };
  changed.length = 0;
  toastError.mockReset();
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: { enabled?: boolean }) => {
    if (cmd === "ssh_terminal_set_enabled") overview = { available: true, enabled: args.enabled!, count: 0 };
    return overview;
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

describe("SshTerminalRow", () => {
  it("is hidden, group and all, where the feature isn't available", async () => {
    overview = { available: false, enabled: false, count: 0 };
    await render();
    expect(host.innerHTML).toBe("");
  });

  it("shows the count and turns every entry off", async () => {
    await render();
    expect(host.textContent).toContain("Use SSH entries from your own terminal");
    expect(host.textContent).toContain("2 entries use it.");
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await act(async () => { toggle().click(); });
    await flush();
    expect(invoke).toHaveBeenCalledWith("ssh_terminal_set_enabled", { enabled: false });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(host.textContent).toContain("No entry uses it yet.");
  });

  it("lets agents ask only once terminal access is on, and shows how to add Notiq", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "ssh_terminal_set_agents") overview = { ...overview, agents: true, exe: "C:/Notiq/notiq.exe" } as typeof overview;
      return overview;
    });
    await render();
    const agents = () => document.querySelector<HTMLButtonElement>('[aria-label="Let AI agents ask to run commands"]')!;
    expect(host.textContent).not.toContain("claude mcp add");
    await act(async () => { agents().click(); });
    await flush();
    expect(invoke).toHaveBeenCalledWith("ssh_terminal_set_agents", { enabled: true });
    expect(host.textContent).toContain('claude mcp add -s user notiq -- "C:/Notiq/notiq.exe" mcp');
  });

  it("follows changes made elsewhere", async () => {
    await render();
    overview = { available: true, enabled: true, count: 1 };
    await act(async () => { changed.forEach((c) => c()); });
    await flush();
    expect(host.textContent).toContain("1 entry uses it.");
  });

  it("stays as it was when switching fails", async () => {
    await render();
    invoke.mockImplementation(async () => { throw "No."; });
    await act(async () => { toggle().click(); });
    await flush();
    expect(toastError).toHaveBeenCalledWith("Couldn't change the terminal setting: No.");
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });
});
