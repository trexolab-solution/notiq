import { describe, expect, it } from "vitest";
import { canAutoCheck, noticeDue, NOTICE_MIN_UPTIME_MS, UPDATE_CHECK_INTERVAL_MS, UPDATE_LATER_MS, type NoticeInput } from "./updateSchedule";

describe("update schedule", () => {
  it("checks hourly", () => {
    expect(UPDATE_CHECK_INTERVAL_MS).toBe(3_600_000);
  });

  it("checks when idle, up to date, or after an error (retry later)", () => {
    for (const s of ["idle", "uptodate", "error"]) expect(canAutoCheck(s)).toBe(true);
  });

  it("stays out of the way while busy or when an update is already waiting", () => {
    for (const s of ["checking", "downloading", "ready", "available", "staged"]) expect(canAutoCheck(s)).toBe(false);
  });
});

describe("when the update card may show", () => {
  const base: NoticeInput = { status: "available", version: "9.0.0", dialogOpen: false, snooze: null, now: 1_000_000, uptimeMs: NOTICE_MIN_UPTIME_MS, calm: true };
  it("shows for an update that waits, or one that is downloaded", () => {
    expect(noticeDue(base)).toBe(true);
    expect(noticeDue({ ...base, status: "staged" })).toBe(true);
  });
  it("stays away while downloading, installing, checking or with no version", () => {
    for (const status of ["downloading", "installing", "checking", "ready", "uptodate", "error", "idle"]) expect(noticeDue({ ...base, status }), status).toBe(false);
    expect(noticeDue({ ...base, version: null })).toBe(false);
  });
  it("waits for a calm moment: not over a dialog, not hidden or behind another window, not right after launch", () => {
    expect(noticeDue({ ...base, dialogOpen: true })).toBe(false);
    expect(noticeDue({ ...base, calm: false })).toBe(false);
    expect(noticeDue({ ...base, uptimeMs: NOTICE_MIN_UPTIME_MS - 1 })).toBe(false);
  });
  it("respects Later for that version only, until it runs out", () => {
    const snooze = { version: "9.0.0", until: base.now + UPDATE_LATER_MS };
    expect(noticeDue({ ...base, snooze })).toBe(false);
    expect(noticeDue({ ...base, snooze, now: snooze.until })).toBe(true);
    expect(noticeDue({ ...base, snooze: { ...snooze, version: "8.9.0" } })).toBe(true);
  });
});
