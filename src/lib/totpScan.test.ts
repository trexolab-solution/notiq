// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("../store", () => ({ useAppStore: { getState: () => ({ refreshVaultTabs: async () => {} }) } }));
const { otpauthLabel, saveScannedTotp } = await import("./totpScan");
const { setVaultRootResolver } = await import("./autofill");

const URI = "otpauth://totp/GitHub:alice%40example.com?secret=JBSW%20Y3DP%20EHPK%203PXP&issuer=GitHub";
const writes = () => invoke.mock.calls.filter((c) => c[0] === "vault_write_file").map((c) => ({ path: c[1].path, entry: JSON.parse(c[1].content) }));

beforeEach(() => {
  invoke.mockReset();
  setVaultRootResolver(async () => "C:/v");
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "vault_list") return [{ rel: "Logins", ext: "", dir: true }, { rel: "Logins/GitHub.nqv", ext: "login", dir: false }];
    if (cmd === "vault_read_file") return { ext: "login", content: JSON.stringify({ v: 1, kind: "login", title: "GitHub", url: "https://github.com", username: "alice", password: "pw", totp: "" }) };
    return undefined;
  });
});

describe("scanned 2FA codes", () => {
  it("names the issuer and account of a link", () => {
    expect(otpauthLabel(URI)).toEqual({ issuer: "GitHub", account: "alice@example.com" });
    expect(otpauthLabel("otpauth://totp/bob?secret=X")).toEqual({ issuer: "", account: "bob" });
    expect(otpauthLabel("nonsense")).toEqual({ issuer: "", account: "" });
  });

  it("adds the key to a chosen login, keeping the rest of it", async () => {
    await expect(saveScannedTotp({ host: "github.com", uri: URI }, { path: "C:/v/Logins/GitHub.nqv", entry: {} as never })).resolves.toBe("added");
    const [w] = writes();
    expect(w.path).toBe("C:/v/Logins/GitHub.nqv");
    expect(w.entry).toMatchObject({ password: "pw", username: "alice", totp: "JBSWY3DPEHPK3PXP" });
  });

  it("creates a new login under a free name", async () => {
    await expect(saveScannedTotp({ host: "github.com", uri: URI }, null)).resolves.toBe("created");
    const [w] = writes();
    expect(w.path).toBe("C:/v/Logins/GitHub 2.nqv");
    expect(w.entry).toMatchObject({ url: "https://github.com", username: "alice@example.com", totp: "JBSWY3DPEHPK3PXP", password: "" });
  });

  it("refuses a link without a key", async () => {
    await expect(saveScannedTotp({ host: "", uri: "otpauth://totp/x" }, null)).rejects.toThrow(/2FA key/);
    expect(writes()).toEqual([]);
  });
});
