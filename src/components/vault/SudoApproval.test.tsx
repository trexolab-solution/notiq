// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { SudoApproval } = await import("./SudoApproval");
const { ARM_MS } = await import("./SshTerminalApproval");

const ASK = { key: "e:01", title: "Alpha", target: "alpha@h:22", command: "/usr/bin/id -u", folder: "/root", runAs: "root", uid: 1000, user: "alpha", reason: "check the user", askedAt: 1_800_000_000, secondsLeft: 100 };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;

afterEach(() => { document.body.innerHTML = ""; invoke.mockReset(); });

describe("SudoApproval", () => {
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
    expect(document.body.textContent).toContain("Run as root on the server?");
    expect(document.body.textContent).toContain("alpha (user id 1000)");
    expect(document.body.textContent).toContain("check the user");
    await act(() => new Promise<void>((r) => setTimeout(r, ARM_MS + 20)));
    expect(button("Run as root").disabled).toBe(true);
    await act(async () => { button("Deny").click(); });
    await flush();
    expect(invoke).toHaveBeenCalledWith("sudo_answer", { key: "e:01", allow: false, password: null, remember: false });
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await act(async () => { root.unmount(); });
  });
});
