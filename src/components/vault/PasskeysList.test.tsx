// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
const vaultWriteFile = vi.fn(async (_path: string, _content: string, _ext: string) => {});
vi.mock("../../lib/vault", async (orig) => ({
  ...(await orig<typeof import("../../lib/vault")>()),
  isVaultPath: () => true,
  vaultWriteFile: (p: string, c: string, e: string) => vaultWriteFile(p, c, e),
  vaultAttachList: async () => [],
}));
vi.mock("../../lib/attachmentLimits", async (orig) => ({
  ...(await orig<typeof import("../../lib/attachmentLimits")>()),
  vaultAttachmentsUsed: async () => 0,
}));
vi.mock("../../lib/vaultDir", () => ({ resolveVaultDir: async () => "C:/vault" }));
vi.mock("../../lib/entrySync", () => ({ planEntryRename: async () => null }));
vi.mock("../../lib/session", async (orig) => ({ ...(await orig<typeof import("../../lib/session")>()), saveSession: async () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { LoginEntryEditor } = await import("./LoginEntryEditor");
const { PasskeysList } = await import("./PasskeysList");
const { useAppStore } = await import("../../store");
const { useVaultStore } = await import("../../store/vaultStore");
const { useEntryUi, setEntryEditing } = await import("../../lib/entryUi");
const { emptyLogin, serializeLogin, parseLogin } = await import("../../lib/loginEntry");
type Tab = import("../../types").Tab;

const PRIVATE_KEY = "PRIVATEKEYMATERIAL";
const passkey = {
  rpId: "github.com", credentialId: "Y3JlZA", userHandle: "dXNlcg", userName: "octo", displayName: "Octo",
  rpName: "GitHub", key: PRIVATE_KEY, alg: -7, created: 1_700_000_000_000,
};

let host: HTMLDivElement;
let root: Root;
const tab = () => useAppStore.getState().tabs[0];
const removeButton = () => document.querySelector<HTMLButtonElement>('[aria-label="Remove the passkey for octo on github.com"]');
const dialog = () => document.querySelector('[role="alertdialog"]');
const inDialog = (text: string) => [...dialog()!.querySelectorAll("button")].find((b) => b.textContent === text)!;
const click = (el: HTMLElement) => act(async () => { el.click(); });

function Host() {
  const t = useAppStore((s) => s.tabs[0]);
  return t ? <LoginEntryEditor tab={t} /> : null;
}

beforeEach(async () => {
  vaultWriteFile.mockClear();
  useVaultStore.setState({ ensureUnlocked: async () => true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const content = serializeLogin({ ...emptyLogin("A"), password: "pw", passkeys: [passkey] });
  const t = { id: "t1", title: "A.nqv", filePath: "C:/vault/A.nqv", content, isDirty: false, isPreview: true, vaultExt: "login", kind: "note" } as unknown as Tab;
  setEntryEditing("t1", false);
  useAppStore.setState({ tabs: [t], activeTabId: "t1" });
  await act(async () => { root.render(<Host />); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  useAppStore.getState().removeTab("t1");
  host.remove();
});

describe("removing a passkey", () => {
  it("offers a labelled Remove while viewing, without showing the private key", () => {
    expect(useEntryUi.getState().editing.t1).toBeUndefined();
    expect(removeButton()!.textContent).toBe("Remove");
    expect(document.body.innerHTML).not.toContain(PRIVATE_KEY);
  });

  it("switches to Edit mode and asks first; Cancel in the question keeps it", async () => {
    await click(removeButton()!);
    expect(useEntryUi.getState().editing.t1).toBe(true);
    expect(tab().isPreview).toBe(false);
    expect(dialog()!.textContent).toContain("removed when this item is saved");
    expect(dialog()!.textContent).toContain("The site still lists it");
    expect(dialog()!.innerHTML).not.toContain(PRIVATE_KEY);
    await click(inDialog("Cancel"));
    expect(dialog()).toBeNull();
    expect(tab().isDirty).toBe(false);
    expect(removeButton()).not.toBeNull();
  });

  it("takes effect on Save, also for the last passkey", async () => {
    await click(removeButton()!);
    await click(inDialog("Remove"));
    expect(removeButton()).toBeNull();
    expect(tab().isDirty).toBe(true);
    expect(vaultWriteFile).not.toHaveBeenCalled();
    await act(async () => { await useAppStore.getState().saveTabToFile("t1"); });
    const written = vaultWriteFile.mock.calls[0][1];
    expect(written).not.toContain(PRIVATE_KEY);
    expect(parseLogin(written).passkeys).toBeUndefined();
    expect(parseLogin(written).password).toBe("pw");
    expect(tab().isDirty).toBe(false);
  });

  it("works the same outside an entry form (no mode to switch)", async () => {
    const onChange = vi.fn();
    await act(async () => { root.render(<PasskeysList value={[passkey]} onChange={onChange} />); });
    await click(removeButton()!);
    await click(inDialog("Remove"));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
