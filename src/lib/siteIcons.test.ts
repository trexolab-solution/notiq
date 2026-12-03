/** Site icons: what a window keeps, shows and drops. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ICON = "data:image/png;base64,iVBORw0KGgo=";
let answers: Record<string, unknown> = {};
const invoke = vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => {
  if (answers[cmd] instanceof Error) throw answers[cmd];
  return answers[cmd];
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

let stateChanged: (e: { payload: { unlocked: boolean } }) => void = () => {};
vi.mock("@tauri-apps/api/event", () => ({ listen: (_name: string, fn: typeof stateChanged) => { stateChanged = fn; return Promise.resolve(() => {}); } }));

const { setSiteIconsEnabled, useSiteIcons } = await import("./siteIcons");
const asked = () => invoke.mock.calls.map(([c]) => c);

beforeEach(() => {
  useSiteIcons.getState().clear();
  invoke.mockClear();
  answers = { site_icons: {}, site_icons_fetch: { "mail.example.com": ICON, "bad.example.com": "https://tracker.example.com/x.png", "worse.example.com": 5 } };
});

describe("site icons", () => {
  it("names no site to the backend and keeps only pictures carried in the answer", async () => {
    await useSiteIcons.getState().load(true);
    expect(invoke.mock.calls).toEqual([["site_icons", undefined], ["site_icons_fetch", undefined]]);
    expect(useSiteIcons.getState().icons).toEqual({ "mail.example.com": ICON });
  });

  it("only reads, and asks nothing, in the quick search and prompt windows", async () => {
    await useSiteIcons.getState().load(false);
    expect(asked()).toEqual(["site_icons"]);
  });

  it("drops them at lock, also an answer still on its way", async () => {
    let release: (v: unknown) => void = () => {};
    invoke.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const loading = useSiteIcons.getState().load(true);
    useSiteIcons.getState().clear();
    release({ "mail.example.com": ICON });
    await loading;
    expect(useSiteIcons.getState().icons).toEqual({});
    expect(asked()).not.toContain("site_icons_fetch");
  });

  it("drops the pictures and the logins' sites when the vault locks, whoever locked it", async () => {
    useSiteIcons.getState().setHosts({ "logins/mail": "mail.example.com" });
    await useSiteIcons.getState().load(true);
    stateChanged({ payload: { unlocked: true } });
    expect(Object.keys(useSiteIcons.getState().icons)).toHaveLength(1);
    stateChanged({ payload: { unlocked: false } });
    expect([useSiteIcons.getState().icons, useSiteIcons.getState().hosts]).toEqual([{}, {}]);
  });

  it("stays quiet when the vault is locked", async () => {
    answers.site_icons = new Error("VAULT_LOCKED");
    await useSiteIcons.getState().load(true);
    expect(useSiteIcons.getState().icons).toEqual({});
  });

  it("forgets the pictures when turned off", async () => {
    await useSiteIcons.getState().load(true);
    await setSiteIconsEnabled(false);
    expect(invoke).toHaveBeenCalledWith("site_icons_set", { enabled: false });
    expect(useSiteIcons.getState().icons).toEqual({});
  });
});
