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
  const render = async (over: object) => {
    const setup = { code: "c", serverId: "s", approver: "a", watching: false, installed: false, outdated: false, problem: null,
      install: "i", download: "d", removal: "r", login: "alpha", passwordSaved: true, auto: [], ...over };
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_setup" ? setup : cmd === "sudo_history" ? [] : { enabled: false }));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoHelperCard path="a.ssh" onSavePassword={() => {}} />); });
    await flush();
    return root;
  };

  const toggle = (label = "Watch this server for root commands") =>
    document.querySelector<HTMLButtonElement>(`[role=switch][aria-label="${label}"]`)!;

  it("asks before starting and Cancel leaves the setting alone", async () => {
    const root = await render({ installed: true });
    await act(async () => toggle().click());
    expect(toggle("Reconnect after unlock").getAttribute("aria-checked")).toBe("true");
    await act(async () => named("Cancel")!.click());
    expect(invoke.mock.calls.some(([cmd]) => cmd === "sudo_watch")).toBe(false);
    await act(async () => root.unmount());
  });

  it.each([true, false])("confirms the reconnect preference (%s)", async (reconnect) => {
    const root = await render({ installed: true });
    await act(async () => toggle().click());
    if (!reconnect) await act(async () => toggle("Reconnect after unlock").click());
    invoke.mockResolvedValueOnce({ installed: true, enabled: true, reconnect, watching: false, auto: [] });
    await act(async () => named("Turn on")!.click());
    expect(invoke).toHaveBeenCalledWith("sudo_watch", { path: "a.ssh", on: true, reconnect });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).toContain("Connecting…");
    await act(async () => root.unmount());
  });

  it("allows immediate OFF during a network retry", async () => {
    const root = await render({ installed: true, enabled: true, reconnect: true, problem: "Offline" });
    expect(document.body.textContent).toContain("Reconnecting automatically");
    invoke.mockResolvedValueOnce({ installed: true, enabled: false, watching: false, auto: [] });
    await act(async () => toggle().click());
    expect(invoke).toHaveBeenCalledWith("sudo_watch", { path: "a.ssh", on: false, reconnect: false });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await act(async () => root.unmount());
  });

  it("offers only setting up where nothing is set up", async () => {
    const root = await render({});
    expect(named("Set up server")).toBeDefined();
    expect(named("Computers")).toBeUndefined();
    expect(document.querySelector("[aria-label='Server helper']")).toBeNull();
    expect(document.querySelector("input[type=password]")).toBeNull();
    await act(async () => { named("Set up server")!.click(); });
    expect(named("Install on server")).toBeDefined();
    await act(async () => { root.unmount(); });
  });

  it("keeps uninstalling behind its button and its own window where the helper is there", async () => {
    const root = await render({ installed: true });
    expect(named("Set up server")).toBeUndefined();
    expect(named("Remove from server")).toBeUndefined();
    await act(async () => { (document.querySelector("[aria-label='Uninstall the helper']") as HTMLButtonElement).click(); });
    expect(named("Remove from server")?.disabled).toBe(true);
    await act(async () => { root.unmount(); });
  });
});
