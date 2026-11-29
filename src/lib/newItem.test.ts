// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const attachList = vi.fn();
const discard = vi.fn();
vi.mock("./vault", async (real) => ({
  ...(await real<typeof import("./vault")>()),
  vaultAttachList: (p: string) => attachList(p),
  vaultDiscardNew: (p: string, expected: string, files: string[]) => discard(p, expected, files),
  isVaultPath: () => true,
}));
const info = vi.fn();
const error = vi.fn();
vi.mock("./toast", () => ({ toast: { info: (m: string) => info(m), error: (m: string) => error(m), success: vi.fn(), warning: vi.fn() } }));

const tabs: Record<string, unknown>[] = [];
vi.mock("../store", () => ({ useAppStore: { getState: () => ({ tabs }) } }));

const { discardNewItem, isBlankContent, isNewItem, newItemState } = await import("./newItem");
const { emptySecret, parseSecret, serializeSecret, SECRET_KINDS } = await import("./secretEntry");
const { emptyLogin, parseLogin, serializeLogin } = await import("./loginEntry");
const { emptyCodes, parseCodes, serializeCodes } = await import("./recoveryCodes");
const { setCodeDraft } = await import("./codeDrafts");
const { trackTabWork } = await import("./tabWork");

const BLANK = serializeSecret(emptySecret("database", "New database"));
const tab = (content = BLANK, stored = BLANK) =>
  ({ id: "t", filePath: "/v/New database.nqv", content, newItem: { blank: BLANK, stored, files: ["mine"] }, vaultLocked: false, isPinned: false });

beforeEach(() => {
  attachList.mockReset().mockResolvedValue([]);
  discard.mockReset().mockResolvedValue(true);
  info.mockReset();
  error.mockReset();
  setCodeDraft("t", "");
  tabs.splice(0, tabs.length, tab());
});

describe("what counts as filled in", () => {
  it("is not what a form writes by itself, for any entry type", () => {
    for (const kind of Object.keys(SECRET_KINDS)) {
      const blank = serializeSecret(emptySecret(kind, "x"));
      expect(isBlankContent(serializeSecret(parseSecret(kind, blank)), blank), kind).toBe(true);
    }
    const login = serializeLogin(emptyLogin("x"));
    expect(isBlankContent(serializeLogin(parseLogin(login)), login)).toBe(true);
    const codes = serializeCodes(emptyCodes("x"));
    expect(isBlankContent(serializeCodes(parseCodes(codes)), codes)).toBe(true);
  });

  it("is anything typed, a new name or a custom field included, and not what was removed again", () => {
    const form = parseSecret("database", BLANK);
    const typed = serializeSecret({ ...form, fields: { ...form.fields, host: "db" } });
    expect(isBlankContent(typed, BLANK)).toBe(false);
    expect(isBlankContent(serializeSecret({ ...form, title: "Mine" }), BLANK)).toBe(false);
    expect(isBlankContent(serializeSecret({ ...form, custom: [{ label: "a", value: "", secret: false }] }), BLANK)).toBe(false);
    expect(isBlankContent(serializeSecret(parseSecret("database", typed.replace('"db"', '""'))), BLANK)).toBe(true);
  });

  it("works for a note's plain text", () => {
    expect(isBlankContent("", "")).toBe(true);
    expect(isBlankContent("  \n", "")).toBe(true);
    expect(isBlankContent("hello", "")).toBe(false);
  });

  it("includes an attached file and text still waiting in a box, and asks when it can't tell", async () => {
    await expect(newItemState("t")).resolves.toBe("blank");
    attachList.mockResolvedValueOnce([{ id: "1" }]);
    await expect(newItemState("t")).resolves.toBe("filled");
    attachList.mockRejectedValueOnce("VAULT_LOCKED");
    await expect(newItemState("t")).resolves.toBe("filled");
    setCodeDraft("t", "abcd-1234");
    await expect(newItemState("t")).resolves.toBe("filled");
  });
});

describe("giving up a new item", () => {
  it("is only for an unlocked item the user never saved", () => {
    expect(isNewItem(tab())).toBe(true);
    expect(isNewItem({ ...tab(), newItem: undefined })).toBe(false);
    expect(isNewItem({ ...tab(), vaultLocked: true })).toBe(false);
  });

  it("removes it as this tab last stored it", async () => {
    tabs[0] = tab("typed", "attached and saved");
    await expect(discardNewItem("t")).resolves.toBe(true);
    expect(discard).toHaveBeenCalledWith("/v/New database.nqv", "attached and saved", ["mine"]);
  });

  it("waits for a save or an attach under way, and then looks at the item as it is then", async () => {
    let finish: () => void = () => {};
    void trackTabWork("t", new Promise<void>((r) => { finish = r; }));
    const state = newItemState("t");
    const gone = discardNewItem("t");
    await new Promise((r) => setTimeout(r, 0));
    expect(discard).not.toHaveBeenCalled();
    expect(attachList).not.toHaveBeenCalled();
    tabs[0] = tab("typed while saving", "typed while saving");
    finish();
    await expect(state).resolves.toBe("filled");
    await expect(gone).resolves.toBe(true);
    expect(discard.mock.calls[0][1]).toBe("typed while saving");
  });

  it("says 'saved' when the user's own Save finished while it waited", async () => {
    let finish: () => void = () => {};
    void trackTabWork("t", new Promise<void>((r) => { finish = r; }));
    const state = newItemState("t");
    tabs[0] = { ...tab(), newItem: undefined };
    finish();
    await expect(state).resolves.toBe("saved");
    expect(attachList).not.toHaveBeenCalled();
  });

  it("leaves a pinned tab's item alone", async () => {
    tabs[0] = { ...tab(), isPinned: true };
    await expect(discardNewItem("t")).resolves.toBe(false);
    expect(discard).not.toHaveBeenCalled();
  });

  it("never removes an item that was saved", async () => {
    tabs[0] = { ...tab(), newItem: undefined };
    await expect(discardNewItem("t")).resolves.toBe(false);
    expect(discard).not.toHaveBeenCalled();
  });

  it("says so when the item changed elsewhere and was kept", async () => {
    discard.mockResolvedValue(false);
    await expect(discardNewItem("t")).resolves.toBe(true);
    expect(info).toHaveBeenCalledWith("This item changed elsewhere, so it was kept.");
  });

  it("keeps the tab open when removing fails, and removes only once for two clicks", async () => {
    discard.mockRejectedValueOnce("VAULT_LOCKED");
    await expect(discardNewItem("t")).resolves.toBe(false);
    expect(error).toHaveBeenCalled();
    const both = await Promise.all([discardNewItem("t"), discardNewItem("t")]);
    expect(both.sort()).toEqual([false, true]);
    expect(discard).toHaveBeenCalledTimes(2);
  });
});
