// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn(async () => undefined);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...(a as [])) }));
const { bugReport, describeError, logError, resetErrorLogLimits, shouldLog } = await import("./errorLog");
const { APP_VERSION } = await import("../config/app");

beforeEach(() => { invoke.mockClear(); resetErrorLogLimits(); });

describe("error log", () => {
  it("describes errors of any shape", () => {
    const e = new TypeError("x is undefined");
    expect(describeError(e)).toMatch(/^TypeError: x is undefined\n/);
    expect(describeError("plain")).toBe("plain");
    expect(describeError({ code: 5 })).toBe('{"code":5}');
  });

  it("writes a burst of the same error once, and at most ten a minute", () => {
    expect(shouldLog("a", 0)).toBe(true);
    expect(shouldLog("a", 1)).toBe(false);
    for (let i = 0; i < 9; i++) expect(shouldLog(`e${i}`, 10 + i)).toBe(true);
    expect(shouldLog("one too many", 20)).toBe(false);
    expect(shouldLog("a minute later", 60_030)).toBe(true);
  });

  it("sends entries to the app's log with their source", () => {
    const boom = new Error("boom");
    logError("main", boom);
    logError("main", boom);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]).toEqual(["error_log_append", { source: "main", text: expect.stringMatching(/^Error: boom/) }]);
  });

  it("builds a report with the version, system and newest entries", () => {
    const log = Array.from({ length: 200 }, (_, i) => `[${i}] main: e${i}`).join("\n");
    const r = bugReport(log, "TestAgent/1.0", 3);
    expect(r).toContain(`Notiq ${APP_VERSION}`);
    expect(r).toContain("System: TestAgent/1.0");
    expect(r).toContain("[197] main: e197\n[198] main: e198\n[199] main: e199");
    expect(r).not.toContain("e196");
    expect(bugReport("", "x")).toContain("(empty)");
  });
});
