// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { SudoHelperCard } = await import("./SudoHelperCard");
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const named = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement | undefined;

afterEach(() => { document.body.innerHTML = ""; invoke.mockReset(); });

describe("SudoHelperCard", () => {
  it("has Uninstall in sight while on, and asks for proof before it", async () => {
    const setup = { code: "c", serverId: "s", approver: "a", watching: true, outdated: false, problem: null, install: "i",
      download: "d", removal: "r", login: "alpha", passwordSaved: true, auto: [] };
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_setup" ? setup : cmd === "sudo_history" ? [] : { enabled: false }));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoHelperCard path="a.ssh" onSavePassword={() => {}} />); });
    await flush();
    expect(document.body.textContent).not.toContain("Set up this server");
    expect(named("Remove from server")).toBeUndefined();
    await act(async () => { named("Uninstall")!.click(); });
    expect(named("Remove from server")?.disabled).toBe(true);
    await act(async () => { root.unmount(); });
  });
});
