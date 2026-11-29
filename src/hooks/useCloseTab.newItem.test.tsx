// @vitest-environment happy-dom
/** Closing tabs of new and of saved vault items, with the real store against a stand-in for the Rust side. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CloseTabControls } from "./useCloseTab";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const calls: [string, Record<string, unknown> | undefined][] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    if (cmd === "vault_attach_list") return [];
    if (cmd === "vault_discard_new") return true;
    if (cmd === "vault_list") return [];
    if (cmd === "vault_status") return { exists: true, unlocked: true };
    return null;
  }),
}));
vi.mock("../lib/session", async (real) => ({ ...(await real<typeof import("../lib/session")>()), saveSession: vi.fn() }));

const { useAppStore } = await import("../store");
const { useVaultStore } = await import("../store/vaultStore");
const { useCloseTab } = await import("./useCloseTab");
const { emptySecret, serializeSecret } = await import("../lib/secretEntry");
const { saveSession } = await import("../lib/session");

const BLANK = serializeSecret(emptySecret("wallet", "New wallet"));
const TYPED = serializeSecret({ ...emptySecret("wallet", "New wallet"), fields: { network: "typed-network" } });
const PATH = "C:/vault/New wallet.nqv";

let controls: CloseTabControls;
let root: Root;
function Probe() { controls = useCloseTab(); return null; }
const settle = async () => { await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); }); };
const removed = () => calls.filter(([c]) => c === "vault_discard_new");
const tab = () => useAppStore.getState().tabs[0];

async function open(extra: Record<string, unknown>) {
  useAppStore.setState({ tabs: [], activeTabId: null });
  act(() => useAppStore.getState().addTab({ filePath: PATH, title: "New wallet", vaultExt: "wallet", content: BLANK, ...extra }));
  await act(async () => { root.render(<Probe />); });
}
const close = async () => { act(() => controls.requestClose(tab().id)); await settle(); };

beforeEach(() => {
  calls.length = 0;
  useVaultStore.setState({ unlocked: true });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; });

describe("closing a vault item's tab", () => {
  it("removes a new item nothing was filled into, without asking", async () => {
    await open({ newItem: { blank: BLANK, stored: BLANK, files: [] } });
    await close();
    expect(controls.pendingTab).toBeNull();
    expect(removed()).toEqual([["vault_discard_new", { path: PATH, expected: BLANK, files: [] }]]);
    expect(useAppStore.getState().tabs).toEqual([]);
  });

  it("asks about a new item with something in it, and Discard removes it", async () => {
    await open({ newItem: { blank: BLANK, stored: BLANK, files: [] } });
    act(() => useAppStore.getState().updateTabContent(tab().id, TYPED));
    await act(async () => { root.render(<Probe />); });
    await close();
    expect(controls.pendingTab?.newItem).toBeTruthy();
    expect(removed()).toEqual([]);
    act(() => controls.handleCancelClose());
    expect(useAppStore.getState().tabs).toHaveLength(1);
    await close();
    act(() => controls.handleDiscardAndClose());
    await settle();
    expect(removed()).toHaveLength(1);
    expect(useAppStore.getState().tabs).toEqual([]);
  });

  it("never removes a saved item: discarding its edits only closes the tab", async () => {
    await open({});
    act(() => useAppStore.getState().updateTabContent(tab().id, TYPED));
    await act(async () => { root.render(<Probe />); });
    await close();
    expect(controls.pendingTab).not.toBeNull();
    act(() => controls.handleDiscardAndClose());
    await settle();
    expect(removed()).toEqual([]);
    expect(useAppStore.getState().tabs).toEqual([]);
  });

  it("closes an untouched saved item without asking or removing", async () => {
    await open({});
    await close();
    expect(removed()).toEqual([]);
    expect(useAppStore.getState().tabs).toEqual([]);
  });

  it("stops treating an item as new once the user saves it, but not when the app saves on its own", async () => {
    await open({ newItem: { blank: BLANK, stored: BLANK, files: [] } });
    act(() => useAppStore.getState().updateTabContent(tab().id, TYPED));
    await act(async () => { await useAppStore.getState().saveTabToFile(tab().id, { automatic: true }); });
    expect(tab().newItem?.stored).toContain("typed-network");
    act(() => useAppStore.getState().updateTabContent(tab().id, tab().content));
    await act(async () => { await useAppStore.getState().saveTabToFile(tab().id); });
    expect(tab().newItem).toBeUndefined();
  });

  it("no longer counts an item as new after a lock, and keeps nothing typed in memory or in the saved session", async () => {
    await open({ newItem: { blank: BLANK, stored: TYPED, files: [] } });
    await act(async () => { await useAppStore.getState().lockVault(); });
    expect(tab().newItem).toBeUndefined();
    expect(JSON.stringify(useAppStore.getState().tabs)).not.toContain("typed-network");
    expect(JSON.stringify(vi.mocked(saveSession).mock.calls.at(-1))).not.toContain("typed-network");
  });

  it("never writes 'new' into the saved session, so a restart can't make a saved item removable", async () => {
    await open({ newItem: { blank: BLANK, stored: BLANK, files: [] } });
    act(() => useAppStore.getState().setActiveTab(tab().id)); // anything that persists
    expect(JSON.stringify(vi.mocked(saveSession).mock.calls.at(-1))).not.toContain("newItem\":{");
    await act(async () => { await useAppStore.getState().saveTabToFile(tab().id); });
    expect(tab().newItem).toBeUndefined();
  });

  it("closes without a question or a removal when the user's Save was still running", async () => {
    await open({ newItem: { blank: BLANK, stored: BLANK, files: [] } });
    act(() => useAppStore.getState().updateTabContent(tab().id, TYPED));
    await act(async () => { root.render(<Probe />); });
    await act(async () => {
      const saving = useAppStore.getState().saveTabToFile(tab().id);
      controls.requestClose(tab().id);
      await saving;
    });
    await settle();
    expect(controls.pendingTab).toBeNull();
    expect(removed()).toEqual([]);
    expect(useAppStore.getState().tabs).toEqual([]);
  });

  it("removes a new note an image was pasted into, as the tab's own file", async () => {
    const { handlePastedImage } = await import("../lib/pasteImage");
    const core = await import("@tauri-apps/api/core");
    const plain = vi.mocked(core.invoke).getMockImplementation()!;
    vi.mocked(core.invoke).mockImplementation(async (cmd, args) => {
      if (cmd === "vault_attach_add") return { id: "pasted-1", name: "img-1.png", mime: "image/png", size: 3, added: 1 };
      return plain(cmd, args);
    });
    await open({ newItem: { blank: "", stored: "", files: [] }, content: "", vaultExt: "md" });
    const editor = { getSelection: () => null, executeEdits: vi.fn() };
    await act(async () => { await handlePastedImage(editor as never, tab().id, new Blob(["abc"], { type: "image/png" })); });
    vi.mocked(core.invoke).mockImplementation(plain);
    expect(tab().newItem?.files).toEqual(["pasted-1"]);
  });

  it("takes the close question away when the vault locks, and doesn't bring it back", async () => {
    await open({ newItem: { blank: BLANK, stored: BLANK, files: [] } });
    act(() => useAppStore.getState().updateTabContent(tab().id, TYPED));
    await act(async () => { root.render(<Probe />); });
    await close();
    expect(controls.pendingTab).not.toBeNull();
    await act(async () => { await useAppStore.getState().lockVault(); });
    await settle();
    expect(controls.pendingTab).toBeNull();
    act(() => useAppStore.setState((s) => ({ tabs: s.tabs.map((t) => ({ ...t, vaultLocked: false })) })));
    await settle();
    expect(controls.pendingTab).toBeNull();
    expect(removed()).toEqual([]);
  });
});
