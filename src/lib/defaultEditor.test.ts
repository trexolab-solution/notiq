// @vitest-environment happy-dom
/** The default-editor question: when it is asked, and what its buttons do. */
import { beforeEach, describe, expect, it, vi } from "vitest";

let status = { supported: true, txt: false, md: false };
const invoke = vi.fn(async (cmd: string): Promise<unknown> => (cmd === "default_editor_status" ? status : undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string) => invoke(cmd) }));
const info = vi.fn();
const remove = vi.fn();
vi.mock("./toast", () => ({ toast: { info: (...a: unknown[]) => info(...a), remove: (id: string) => remove(id), error: vi.fn() } }));

const { countLaunch, maybeAskDefaultEditor, FIRST_ASK_LAUNCH, QUIET_MS } = await import("./defaultEditor");

const NOW = 1_800_000_000_000;
const actions = () => (info.mock.calls[0][1] as { actions: { label: string; onClick: () => void }[] }).actions;
const press = (label: string) => actions().find((a) => a.label === label)!.onClick();

beforeEach(() => {
  localStorage.clear();
  status = { supported: true, txt: false, md: false };
  invoke.mockClear(); info.mockClear(); remove.mockClear();
});

describe("asking to be the default editor", () => {
  it("counts launches and stays quiet for the first ones", async () => {
    expect([countLaunch(), countLaunch(), countLaunch()]).toEqual([1, 2, 3]);
    expect(await maybeAskDefaultEditor(FIRST_ASK_LAUNCH - 1, NOW)).toBe(false);
    expect(info).not.toHaveBeenCalled();
  });

  it("asks once, then is quiet for three weeks however the notice was closed", async () => {
    expect(await maybeAskDefaultEditor(FIRST_ASK_LAUNCH, NOW)).toBe(true);
    expect(actions().map((a) => a.label)).toEqual(["Set as default", "Not now", "Don't ask again"]);
    expect(await maybeAskDefaultEditor(10, NOW + QUIET_MS - 1)).toBe(false);
    expect(await maybeAskDefaultEditor(11, NOW + QUIET_MS)).toBe(true);
  });

  it("never asks again after 'Don't ask again'", async () => {
    await maybeAskDefaultEditor(FIRST_ASK_LAUNCH, NOW);
    press("Don't ask again");
    expect(await maybeAskDefaultEditor(99, NOW + 10 * QUIET_MS)).toBe(false);
  });

  it("opens Windows Settings only when 'Set as default' is pressed", async () => {
    await maybeAskDefaultEditor(FIRST_ASK_LAUNCH, NOW);
    expect(invoke).not.toHaveBeenCalledWith("default_editor_open_settings");
    press("Set as default");
    expect(invoke).toHaveBeenCalledWith("default_editor_open_settings");
    expect(remove).toHaveBeenCalledWith("default-editor");
  });

  it("doesn't ask when .txt already opens with Notiq, or where it isn't supported", async () => {
    status = { supported: true, txt: true, md: false };
    expect(await maybeAskDefaultEditor(FIRST_ASK_LAUNCH, NOW)).toBe(false);
    status = { supported: false, txt: false, md: false };
    expect(await maybeAskDefaultEditor(FIRST_ASK_LAUNCH, NOW)).toBe(false);
    expect(info).not.toHaveBeenCalled();
  });
});
