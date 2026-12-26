// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { SudoApproval } = await import("./SudoApproval");
const { ARM_MS } = await import("./SshTerminalApproval");

const ASK = { key: "e:01", title: "Alpha", target: "alpha@h:22", command: "/usr/bin/id -u", folder: "/root", runAs: "root", uid: 1000, user: "alpha", reason: "check the user", askedAt: 1_800_000_000, secondsLeft: 100, script: false, content: null, update: null, approver: null, touches: false };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;

// The test page lays nothing out: everything gets a size, with the end of the text inside the dialog.
beforeEach(() => { vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ height: 100, bottom: 100 } as DOMRect); });
afterEach(() => { document.body.innerHTML = ""; invoke.mockReset(); vi.restoreAllMocks(); });

describe("SudoApproval", () => {
  it("does not run a command whose end has not been on screen", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(900);
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_pending" ? [ASK] : undefined));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoApproval />); });
    await flush();
    await act(() => new Promise<void>((r) => setTimeout(r, ARM_MS + 20)));
    const input = document.querySelector("input[type=password]") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "made-up");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("There is more below");
    expect(button("Run as root").disabled).toBe(true);
    const pre = document.querySelector("pre") as HTMLElement;
    Object.defineProperty(pre, "clientHeight", { value: 300 });
    const scroll = async (to: number) => {
      pre.scrollTop = to;
      await act(async () => { pre.dispatchEvent(new Event("scroll", { bubbles: true })); });
    };
    // Jumping to the end skips the middle.
    await scroll(600);
    expect(button("Run as root").disabled).toBe(true);
    for (const to of [0, 300, 600]) await scroll(to);
    expect(button("Run as root").disabled).toBe(false);
    height.mockRestore();
    await act(async () => { root.unmount(); });
  });

  it("runs only with the master password, and Deny sends none", async () => {
    let pending = [ASK];
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "sudo_pending") return pending;
      if (cmd === "sudo_answer") pending = [];
      return undefined;
    });
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoApproval />); });
    await flush();
    expect(document.body.textContent).toContain("/usr/bin/id -u");
    expect(document.body.textContent).toContain("Run as root?");
    expect(document.body.textContent).toContain("alpha (user id 1000)");
    expect(document.body.textContent).toContain("check the user");
    await act(() => new Promise<void>((r) => setTimeout(r, ARM_MS + 20)));
    expect(button("Run as root").disabled).toBe(true);
    await act(async () => { button("Deny").click(); });
    await flush();
    expect(invoke).toHaveBeenCalledWith("sudo_answer", { key: "e:01", allow: false, password: null, remember: false, hello: false });
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await act(async () => { root.unmount(); });
  });

  it("spells out a request to let another computer approve", async () => {
    const approver = { add: true, name: "laptop", code: "abab abab abab abab", this: false };
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_pending" ? [{ ...ASK, approver }] : undefined));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoApproval />); });
    await flush();
    expect(document.body.textContent).toContain("lets another computer approve");
    expect(document.body.textContent).toContain("abab abab abab abab");
    expect(document.body.textContent).not.toContain("Don't ask again");
    await act(async () => { root.unmount(); });
  });

  it("asks nothing to be read through for Notiq's own update", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_pending" ? [{ ...ASK, update: true, script: true }] : undefined));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoApproval />); });
    await flush();
    expect(document.body.textContent).toContain("Notiq's own helper update");
    expect(document.body.textContent).not.toContain("This runs a script");
    expect(document.body.textContent).not.toContain("To enable Run");
    await act(async () => { root.unmount(); });
  });

  it("opens with the cursor in the password box", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_pending" ? [ASK] : undefined));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoApproval />); });
    await flush();
    expect((document.activeElement as HTMLInputElement | null)?.autocomplete).toBe("current-password");
    await act(async () => { root.unmount(); });
  });

  it("colours the countdown as it runs out, and tells its window when there is nothing left", async () => {
    let asks = [{ ...ASK, secondsLeft: 8 }];
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_pending" ? asks : undefined));
    const told: boolean[] = [];
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoApproval onAsking={(a) => told.push(a)} />); });
    await flush();
    expect(document.querySelector("[data-testid=sudo-countdown]")?.className).toContain("animate-pulse");
    asks = [];
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); });
    expect(told).toEqual([true, false]);
    await act(async () => { root.unmount(); });
  });

  it("keeps what was read when only the window around the command changes size", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(900);
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_pending" ? [ASK] : undefined));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoApproval />); });
    await flush();
    const pre = document.querySelector("pre") as HTMLElement;
    Object.defineProperty(pre, "clientHeight", { value: 300 });
    // The first change of size is the box's own; reading starts again from there.
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    for (const to of [0, 300, 600]) {
      pre.scrollTop = to;
      await act(async () => { pre.dispatchEvent(new Event("scroll", { bubbles: true })); });
    }
    expect(document.body.textContent).not.toContain("To enable Run");
    await act(async () => { window.dispatchEvent(new Event("resize")); });
    expect(document.body.textContent).not.toContain("To enable Run");
    expect(pre.scrollTop).toBe(600);
    height.mockRestore();
    await act(async () => { root.unmount(); });
  });

  it("says when a request only looks like the helper update", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_pending" ? [{ ...ASK, update: false }] : undefined));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoApproval />); });
    await flush();
    expect(document.body.textContent).toContain("not Notiq's helper update");
    await act(async () => { root.unmount(); });
  });

  it("shows the script that will run", async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_pending" ? [{ ...ASK, script: true, content: "#!/bin/sh\necho deploy\n" }] : undefined));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoApproval />); });
    await flush();
    expect(document.body.textContent).not.toContain("echo deploy");
    await act(async () => { button("View command4 lines")?.click(); });
    expect(document.body.textContent).toContain("echo deploy");
    expect(document.body.textContent).toContain("runs the copy shown above");
    expect(document.body.textContent).not.toContain("Don't ask again");
    await act(async () => { root.unmount(); });
  });

  it("approves with Windows Hello when it is on and no password is typed", async () => {
    let pending = [ASK];
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "sudo_pending") return pending;
      if (cmd === "hello_status") return { supported: true, enabled: true };
      if (cmd === "sudo_answer") pending = [];
      return undefined;
    });
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoApproval />); });
    await flush();
    await act(() => new Promise<void>((r) => setTimeout(r, ARM_MS + 20)));
    await act(async () => { button("Run with Windows Hello").click(); });
    await flush();
    expect(invoke).toHaveBeenCalledWith("sudo_answer", { key: "e:01", allow: true, password: null, remember: false, hello: true });
    await act(async () => { root.unmount(); });
  });

  it("keeps a script closed, and Run off, until it is opened; its line breaks are shown as lines", async () => {
    const command = "/bin/sh -c 'set -e\\necho \\\\n done'";
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_pending" ? [{ ...ASK, script: true, command }] : undefined));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoApproval />); });
    await flush();
    await act(() => new Promise<void>((r) => setTimeout(r, ARM_MS + 20)));
    const input = document.querySelector("input[type=password]") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "made-up");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.querySelector("pre")).toBeNull();
    expect(button("Run as root").disabled).toBe(true);
    await act(async () => { button("View the command to enable Run.").click(); });
    // A real break becomes a line; a typed backslash-n stays as written.
    expect(document.querySelector("pre")?.textContent).toBe("/bin/sh -c 'set -e\necho \\\\n done'");
    expect(button("Run as root").disabled).toBe(false);
    await act(async () => { root.unmount(); });
  });

  it("lays out a reason written in the four lines, and shows any other as it came", async () => {
    const show = async (reason: string) => {
      invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_pending" ? [{ ...ASK, reason }] : undefined));
      const root = createRoot(document.body.appendChild(document.createElement("div")));
      await act(async () => { root.render(<SudoApproval />); });
      await flush();
      const note = document.querySelector("[data-testid=ssh-run-reason]")!.textContent!;
      await act(async () => { root.unmount(); });
      return note;
    };
    const laid = await show("What: restart nginx\nWhy: new config\nUndo: restart again");
    expect(laid).toContain("Whynew config");
    expect(laid.startsWith("The AI says (not checked by Notiq)")).toBe(true);
    for (const other of ["first\nWhat: restart nginx", "Why: x\nWhat: y", "What: a\nWhat: b"]) {
      expect(await show(other)).toContain("in the AI's words");
    }
  });
});
