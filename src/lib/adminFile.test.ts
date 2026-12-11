import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
const readTextFile = vi.fn();
const writeTextFile = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/plugin-fs", () => ({
  readTextFile: (p: string) => readTextFile(p),
  writeTextFile: (p: string, c: string) => writeTextFile(p, c),
}));

const { AdminDeclined, endAdminAccess, hasAdminAccess, readText, useAdminFiles, writeText } = await import("./adminFile");

const PATH = "C:/Windows/System32/drivers/etc/hosts";
const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd);
let allow = true;
let needed = true;

beforeEach(() => {
  allow = true;
  needed = true;
  useAdminFiles.setState({ paths: [] });
  readTextFile.mockReset().mockRejectedValue("Access is denied. (os error 5)");
  writeTextFile.mockReset().mockRejectedValue("Access is denied. (os error 5)");
  invoke.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === "elevated_needed") return needed;
    if (cmd === "elevated_grant") return allow;
    if (cmd === "elevated_read") return new TextEncoder().encode("127.0.0.1 localhost").buffer;
    return undefined;
  });
});

describe("administrator files", () => {
  it("asks once, then saves and reads without asking again", async () => {
    await writeText(PATH, "one");
    await writeText(PATH.replace(/\//g, "\\"), "two");
    expect(await readText(PATH, true)).toBe("127.0.0.1 localhost");
    expect(calls("elevated_grant")).toHaveLength(1);
    expect(calls("elevated_write").map((c) => c[1].content)).toEqual(["one", "two"]);
  });

  it("writes nothing when the person says no", async () => {
    allow = false;
    await expect(writeText(PATH, "x")).rejects.toBeInstanceOf(AdminDeclined);
    expect(calls("elevated_write")).toHaveLength(0);
    expect(hasAdminAccess(PATH)).toBe(false);
  });

  it("does not ask for other errors, or from a background read", async () => {
    needed = false;
    await expect(writeText(PATH, "x")).rejects.toContain("os error 5");
    needed = true;
    await expect(readText(PATH, false)).rejects.toContain("os error 5");
    expect(calls("elevated_grant")).toHaveLength(0);
  });

  it("asks again after access is ended", async () => {
    await writeText(PATH, "one");
    await endAdminAccess(PATH);
    expect(calls("elevated_revoke")).toHaveLength(1);
    await writeText(PATH, "two");
    expect(calls("elevated_grant")).toHaveLength(2);
  });
});
