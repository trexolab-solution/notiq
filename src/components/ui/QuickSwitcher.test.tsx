// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const openEntry = vi.fn();
vi.mock("../vault/sidebar/actions", () => ({ openEntry: (...a: unknown[]) => openEntry(...a) }));
const requestSshLink = vi.fn();
vi.mock("../../lib/sshLinks", () => ({ requestSshLink: (...a: unknown[]) => requestSshLink(...a) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { QuickSwitcher } = await import("./QuickSwitcher");
const { useVaultStore } = await import("../../store/vaultStore");

let host: HTMLDivElement;
let root: Root;
const type = async (text: string) => {
  const input = document.querySelector<HTMLInputElement>(".cmdk__input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const rows = () => [...document.querySelectorAll<HTMLButtonElement>(".cmdk__item")].map((b) => b.querySelector(".cmdk__label")!.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "vault_default_dir") return "C:/v";
    if (cmd === "vault_list") return [{ rel: "Servers/Prod.nqv", ext: "ssh" }, { rel: "Plans.nqv", ext: "md" }];
    return undefined;
  });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); useVaultStore.setState({ unlocked: false } as never); vi.useRealTimers(); });

describe("QuickSwitcher", () => {
  it("adds matching vault entries and servers to the commands", async () => {
    useVaultStore.setState({ unlocked: true } as never);
    const run = vi.fn();
    await act(async () => { root.render(<QuickSwitcher commands={[{ id: "a", label: "Print plan", group: "Actions", run }]} onClose={() => {}} />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await type("pr");
    expect(rows()).toEqual(["Print plan", "Prod", "Prod"]); // the action, the server (terminal), the entry
    await act(async () => { document.querySelectorAll<HTMLButtonElement>(".cmdk__item")[1].click(); await vi.advanceTimersByTimeAsync(5); });
    expect(requestSshLink).toHaveBeenCalledWith("Servers/Prod");
    await type("plans");
    await act(async () => { document.querySelectorAll<HTMLButtonElement>(".cmdk__item")[0].click(); await vi.advanceTimersByTimeAsync(5); });
    expect(openEntry).toHaveBeenCalledWith("C:/v", "Plans.nqv");
  });

  it("offers to unlock when the vault is locked", async () => {
    await act(async () => { root.render(<QuickSwitcher commands={[]} queryCommands={() => []} onClose={() => {}} />); });
    await type("plans");
    expect(rows()).toEqual(["Unlock the vault to search it too"]);
  });
});
