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
const writeText = vi.fn(async (_text: string) => {});
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: (t: string) => writeText(t) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { SshTerminalCard } = await import("./SshTerminalCard");
const { useVaultStore } = await import("../../store/vaultStore");
type Tab = import("../../types").Tab;
type Status = import("../../lib/sshTerminal").SshTerminalStatus;

const PATH = "C:/vault/SSH/Demo.nqv";
const BLOCK = "Host demo\n  HostName demo.example.com\n  User alice";
const OFF: Status = {
  available: true, enabled: false, alias: "demo", configBlock: "", configPath: "C:\\Users\\alice\\.ssh\\config",
  configState: "absent", lastConnected: null, problem: null,
};
const ON: Status = { ...OFF, enabled: true, configBlock: BLOCK };
const makeTab = (over: Partial<Tab> = {}) => ({ id: "t1", title: "Demo.nqv", filePath: PATH, content: "", isDirty: false, vaultExt: "ssh", ...over } as unknown as Tab);

let host: HTMLDivElement;
let root: Root;
let status: Status;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const byText = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const btn = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const input = () => document.querySelector<HTMLInputElement>("#ssh-terminal-name")!;
const typeName = async (value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd);

async function render(tab = makeTab()) {
  await act(async () => { root.render(<SshTerminalCard tab={tab} />); });
  await flush();
}

beforeEach(() => {
  status = OFF;
  changed.length = 0;
  writeText.mockClear();
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: { alias?: string }) => {
    if (cmd === "ssh_terminal_enable") status = { ...ON, alias: args.alias! };
    if (cmd === "ssh_terminal_disable") status = OFF;
    if (cmd === "ssh_terminal_config_add") status = { ...status, configState: "added" };
    if (cmd === "ssh_terminal_config_remove") status = { ...status, configState: "absent" };
    return status;
  });
  useVaultStore.setState({ unlocked: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

describe("SshTerminalCard", () => {
  it("shows nothing where the feature isn't available", async () => {
    status = { ...OFF, available: false };
    await render();
    expect(host.innerHTML).toBe("");
  });

  it("turns on with the suggested name, then off again", async () => {
    await render();
    await click(btn("Turn on terminal access"));
    expect(calls("ssh_terminal_enable")[0][1]).toEqual({ path: PATH, alias: "demo" });
    expect(calls("ssh_terminal_config_add")[0][1]).toEqual({ path: PATH });
    expect(host.textContent).toContain("Linked to your SSH config");
    expect(host.textContent).toContain("Your key and password stay in the vault.");
    expect(host.querySelector("[data-ssh-config-block]")!.textContent).toBe(BLOCK);
    expect(host.textContent).toContain("ssh demo");
    expect(host.textContent).not.toContain("Last connected");

    await click(btn("Turn off terminal access"));
    expect(calls("ssh_terminal_disable")[0][1]).toEqual({ path: PATH });
    expect(btn("Turn on terminal access")).toBeTruthy();
  });

  it("adds, updates and removes the config block, with copy always there", async () => {
    status = ON;
    await render();
    const lines = () => host.querySelector("[data-ssh-config-block]")!.parentElement!;
    expect(lines().hidden).toBe(true);
    await click(btn("View config lines"));
    expect(lines().hidden).toBe(false);
    await click(btn("Copy SSH config block"));
    expect(writeText).toHaveBeenCalledWith(BLOCK);
    expect(btn("Unlink from SSH config")).toBeNull();

    await click(btn("Link to SSH config"));
    expect(host.textContent).toContain("Linked to your SSH config");
    expect(btn("SSH config block copied")).toBeTruthy();
    await click(btn("Unlink from SSH config"));
    expect(btn("Link to SSH config")).toBeTruthy();

    status = { ...ON, configState: "outdated" };
    await act(async () => { changed.forEach((c) => c()); });
    await flush();
    expect(btn("Unlink from SSH config")).toBeTruthy();
    await click(btn("Update SSH config link"));
    expect(calls("ssh_terminal_config_add")).toHaveLength(2);
  });

  it("says when ssh is blocked by file permissions, and fixes them on a click", async () => {
    const access = { file: "C:\Users\alice\.ssh\config", account: "PC\Sandbox", fixable: true };
    status = { ...ON, configState: "added", access };
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "ssh_terminal_fix_access") status = { ...status, access: null };
      return status;
    });
    await render();
    expect(host.textContent).toContain("SSH is blocked");
    expect(host.textContent).toContain("PC\Sandbox");
    expect(host.textContent).not.toContain("Linked to your SSH config");
    expect(calls("ssh_terminal_fix_access")).toHaveLength(0);

    await click(byText("Fix permissions"));
    expect(calls("ssh_terminal_fix_access")[0][1]).toEqual({ path: PATH });
    expect(host.textContent).toContain("Linked to your SSH config");
    expect(byText("Fix permissions")).toBeUndefined();
  });

  it("keeps access on and offers to link when the SSH config can't be changed", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "ssh_terminal_enable") status = ON;
      if (cmd === "ssh_terminal_config_add") throw "Your SSH config already has a Host named demo.";
      return status;
    });
    await render();
    await click(btn("Turn on terminal access"));
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("Your SSH config already has a Host named demo.");
    expect(btn("Turn off terminal access")).toBeTruthy();
    expect(host.textContent).toContain("Not linked");
    expect(btn("Link to SSH config")).toBeTruthy();
  });

  it("checks the terminal name and saves a new one by enabling again", async () => {
    status = ON;
    await render();
    expect(byText("Save name")).toBeUndefined();
    await typeName("Bad Name");
    expect(input().getAttribute("aria-invalid")).toBe("true");
    expect(host.textContent).toContain("Use 1 to 63 lower-case letters");
    expect(byText("Save name")!.disabled).toBe(true);

    await typeName("web-demo-1");
    await click(byText("Save name"));
    expect(calls("ssh_terminal_enable")[0][1]).toEqual({ path: PATH, alias: "web-demo-1" });
    expect(byText("Save name")).toBeUndefined();
    expect(host.textContent).toContain("ssh web-demo-1");
  });

  it("shows the backend's error and keeps what was typed", async () => {
    status = ON;
    await render();
    invoke.mockImplementation(async (cmd: string) => { if (cmd === "ssh_terminal_enable") throw "That name is already used."; return status; });
    await typeName("taken");
    await click(byText("Save name"));
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("That name is already used.");
    expect(input().value).toBe("taken");
  });

  it("waits for a save before turning on or touching the config", async () => {
    await render(makeTab({ isDirty: true }));
    expect(btn("Turn on terminal access")!.disabled).toBe(true);
    expect(host.textContent).toContain("Save this entry (Ctrl+S) first");

    status = ON;
    await render(makeTab({ isDirty: true, content: "x" }));
    await act(async () => { changed.forEach((c) => c()); });
    await flush();
    expect(btn("Link to SSH config")!.disabled).toBe(true);
    expect(btn("Copy SSH config block")!.disabled).toBe(false);
  });

  it("does nothing while the vault is locked, and says so", async () => {
    useVaultStore.setState({ unlocked: false });
    await render();
    expect(btn("Turn on terminal access")!.disabled).toBe(true);
    expect(host.textContent).toContain("Unlock the vault first.");
  });

  it("says why it can't work, and when it last connected", async () => {
    status = { ...OFF, problem: "Add a username first." };
    await render();
    expect(host.textContent).toContain("Add a username first.");
    expect(btn("Turn on terminal access")!.disabled).toBe(true);

    status = { ...ON, lastConnected: Date.UTC(2026, 0, 15, 12) };
    await act(async () => { changed.forEach((c) => c()); });
    await flush();
    expect(host.textContent).toContain("Last connected");
    expect(host.textContent).toContain("2026");
  });
});
