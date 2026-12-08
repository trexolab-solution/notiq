// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const openEntry = vi.fn();
vi.mock("../vault/sidebar/actions", () => ({ openEntry: (...a: unknown[]) => openEntry(...a) }));
vi.mock("../../lib/session", async (orig) => ({ ...(await orig<typeof import("../../lib/session")>()), saveSession: async () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { Backlinks } = await import("./Backlinks");
const { useAppStore } = await import("../../store");
const { useVaultStore } = await import("../../store/vaultStore");
type Tab = import("../../types").Tab;

const tab = (id: string, title: string, content: string, over: Partial<Tab> = {}) => ({ id, title, content, isDirty: false, kind: "note", ...over } as unknown as Tab);
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "vault_default_dir") return "C:/v";
    if (cmd === "vault_list") return [{ rel: "Journal.nqv", ext: "md", dir: false, trashed_at: null }];
    if (cmd === "vault_read_file") return { ext: "md", content: "Today: worked on [[Plan]]." };
    return undefined;
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); useVaultStore.setState({ unlocked: false } as never); });

describe("Backlinks", () => {
  it("lists open notes and vault notes linking here, and opens them", async () => {
    const plan = tab("p", "Plan.md", "# Plan");
    useAppStore.setState({ tabs: [plan, tab("a", "Ideas", "see [[plan]]"), tab("b", "Other", "nothing"), tab("s", "Login", "[[Plan]]", { vaultExt: "login" })], activeTabId: "p" });
    useVaultStore.setState({ unlocked: true } as never);
    await act(async () => { root.render(<Backlinks tab={plan} />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const section = host.querySelector("[data-backlinks]")!;
    expect(section.textContent).toContain("Linked from 2 notes");
    const rows = [...section.querySelectorAll("li button")];
    expect(rows.map((b) => b.textContent)).toEqual([expect.stringContaining("Ideas"), expect.stringContaining("Journal")]);
    await act(async () => { (rows[0] as HTMLElement).click(); });
    expect(useAppStore.getState().activeTabId).toBe("a");
    await act(async () => { (rows[1] as HTMLElement).click(); });
    expect(openEntry).toHaveBeenCalledWith("C:/v", "Journal.nqv");
  });

  it("shows nothing when no note links here", async () => {
    const lone = tab("l", "Lonely", "");
    useAppStore.setState({ tabs: [lone, tab("x", "X", "[[Other]]")], activeTabId: "l" });
    await act(async () => { root.render(<Backlinks tab={lone} />); });
    expect(host.querySelector("[data-backlinks]")).toBeNull();
  });
});
