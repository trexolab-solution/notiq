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
vi.mock("../../lib/toast", () => ({ toast: { info: vi.fn(), error: (...a: unknown[]) => toastError(...a), success: vi.fn(), warning: vi.fn() } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { SshTerminalApproval, ARM_MS } = await import("./SshTerminalApproval");
const { useVaultStore } = await import("../../store/vaultStore");
type Request = import("../../lib/sshTerminal").SshTerminalRequest;

const CONNECT: Request = { id: 1, kind: "connect", alias: "demo", title: "Demo server", target: "alice@demo.example.com:22", locked: false, hostKey: null };
const TRUST: Request = { ...CONNECT, id: 2, kind: "trust", hostKey: { host: "demo.example.com", port: 22, alg: "ssh-ed25519", fp: "SHA256:madeUpFingerprint" } };

let host: HTMLDivElement;
let root: Root;
let pending: Request | null;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const byText = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const dialog = () => document.querySelector('[role="alertdialog"]');
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const arm = () => act(() => new Promise<void>((r) => setTimeout(r, ARM_MS + 20)));
const answers = () => invoke.mock.calls.filter((c) => c[0] === "ssh_terminal_answer").map((c) => c[1]);
const announce = async () => { await act(async () => { changed.forEach((c) => c()); }); await flush(); };

async function render() {
  await act(async () => { root.render(<SshTerminalApproval />); });
  await flush();
}

beforeEach(() => {
  pending = null;
  changed.length = 0;
  toastError.mockReset();
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "ssh_terminal_pending") return pending;
    if (cmd === "ssh_terminal_answer") pending = null;
    return null;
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

describe("SshTerminalApproval", () => {
  it("shows nothing until a change brings a request, then asks with Deny focused", async () => {
    await render();
    expect(dialog()).toBeNull();
    pending = CONNECT;
    await announce();
    const text = dialog()!.textContent!;
    expect(text).toContain("A program on this PC wants to connect to this server.");
    expect(text).toContain("Demo server");
    expect(text).toContain("alice@demo.example.com:22");
    expect(text).toContain("demo");
    expect(document.activeElement).toBe(byText("Deny"));
    expect(document.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked).toBe(false);
  });

  it("says which program started the connection, or that it is unknown", async () => {
    pending = { ...CONNECT, program: "PowerShell (Windows Terminal)", programPath: "C:\\Demo\\pwsh.exe" };
    await render();
    const row = () => document.querySelector('[data-testid="ssh-terminal-program"]')!;
    expect(dialog()!.textContent).toContain("Started by");
    expect(row().textContent).toBe("PowerShell (Windows Terminal)");

    pending = { ...CONNECT, id: 5 };
    await announce();
    expect(row().textContent).toBe("Unknown program");
    // Not a reason to block: Allow still works.
    await arm();
    expect(byText("Allow")!.disabled).toBe(false);
  });

  it("allows once, with the 10 minute box only when ticked", async () => {
    pending = CONNECT;
    await render();
    await click(document.querySelector("input[type=checkbox]"));
    await arm();
    await click(byText("Allow"));
    expect(answers()).toEqual([{ id: 1, allow: true, remember: true }]);
    expect(dialog()).toBeNull();

    pending = { ...CONNECT, id: 3 };
    await announce();
    expect(document.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked).toBe(false);
    expect(byText("Allow")!.disabled).toBe(true);
    await arm();
    await click(byText("Allow"));
    expect(answers()[1]).toEqual({ id: 3, allow: true, remember: false });
  });

  it("denies on Escape", async () => {
    pending = CONNECT;
    await render();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    await flush();
    expect(answers()).toEqual([{ id: 1, allow: false, remember: false }]);
    expect(dialog()).toBeNull();
  });

  it("answers once however fast it is clicked, and ignores the second half of a double click", async () => {
    pending = CONNECT;
    await render();
    await arm();
    const allow = byText("Allow")!;
    await act(async () => { allow.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })); });
    expect(answers()).toHaveLength(0);
    await act(async () => { allow.click(); allow.click(); });
    await flush();
    expect(answers()).toHaveLength(1);
  });

  it("doesn't bring back an answered request from a late read", async () => {
    pending = CONNECT;
    await render();
    invoke.mockImplementation(async (cmd: string) => (cmd === "ssh_terminal_pending" ? CONNECT : null));
    await click(byText("Deny"));
    expect(dialog()).toBeNull();
  });

  it("reports a stale request and drops it", async () => {
    pending = CONNECT;
    await render();
    invoke.mockImplementation(async (cmd: string) => { if (cmd === "ssh_terminal_answer") throw "That request is gone."; return null; });
    await arm();
    await click(byText("Allow"));
    expect(toastError).toHaveBeenCalledWith("Couldn't answer the terminal: That request is gone.");
    expect(dialog()).toBeNull();
  });

  it("shows the server's key for a first connection, with no remember box", async () => {
    pending = TRUST;
    await render();
    const text = dialog()!.textContent!;
    expect(text).toContain("first time");
    expect(text).toContain("ssh-ed25519");
    expect(text).toContain("SHA256:madeUpFingerprint");
    expect(document.querySelector("input[type=checkbox]")).toBeNull();
    expect(document.activeElement).toBe(byText("Cancel"));
    expect(text).toContain("Key ofdemo.example.com:22");
    await arm();
    await click(byText("Trust and connect"));
    expect(answers()).toEqual([{ id: 2, allow: true, remember: false }]);
  });

  it("shows an agent's whole command, with Deny focused and auto-approve off", async () => {
    pending = { ...CONNECT, id: 3, kind: "run", command: "apt-get update\napt-get -y upgrade", reason: "Packages are old." };
    await render();
    expect(dialog()!.textContent).toContain("Run this command?");
    expect(document.querySelector('[data-testid="ssh-run-command"]')!.textContent).toBe("apt-get update\napt-get -y upgrade");
    expect(document.querySelector('[data-testid="ssh-run-reason"]')!.textContent).toContain("not checked by Notiq");
    expect(document.querySelector('[data-testid="ssh-run-reason"]')!.textContent).toContain("Packages are old.");
    expect(document.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked).toBe(false);
    expect(document.activeElement).toBe(byText("Deny"));
    await arm();
    await click(byText("Run"));
    expect(answers()).toEqual([{ id: 3, allow: true, remember: false }]);
  });

  it("is a banner with Deny while locked, and asks properly after the unlock", async () => {
    useVaultStore.setState({ unlocked: false });
    pending = { ...CONNECT, locked: true };
    await render();
    expect(dialog()).toBeNull();
    expect(document.querySelector(".dlg-scrim")).toBeNull();
    expect(document.body.textContent).toContain("A terminal is waiting. Unlock Notiq to continue.");

    pending = CONNECT;
    await act(async () => { useVaultStore.setState({ unlocked: true }); });
    await flush();
    expect(dialog()).toBeTruthy();

    pending = { ...CONNECT, locked: true };
    await announce();
    await click(byText("Deny"));
    expect(answers()).toEqual([{ id: 1, allow: false, remember: false }]);
    expect(document.body.textContent).not.toContain("A terminal is waiting");
  });

  it("warns before auto-approving a server's commands, and sends it only when ticked", async () => {
    pending = { ...CONNECT, id: 9, kind: "run", command: "uptime" };
    await render();
    expect(document.querySelector('[data-testid="ssh-auto-warning"]')).toBeNull();
    await click(document.querySelector("input[type=checkbox]"));
    expect(document.querySelector('[data-testid="ssh-auto-warning"]')!.textContent).toContain("without showing it to you");
    await arm();
    await click(byText("Run and auto-approve"));
    expect(answers()).toEqual([{ id: 9, allow: true, remember: true }]);
  });
});
