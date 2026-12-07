// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  EMPTY_NUDGE_STATE, MIN_LOGINS, dismissNudge, isExtensionConnected, nudgeEligible, readNudgeState, recordExtensionSeen,
  resetExtensionNudge, snoozeDays, snoozeExtensionNudge, snoozeNudge, withLastSeen, dismissExtensionNudge, type NudgeInput,
} from "./extensionNudge";

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;
const ok: NudgeInput = {
  now: NOW, state: EMPTY_NUDGE_STATE, supported: true, vaultExists: true, unlocked: true, loginCount: 5, liveLastSeen: null,
};

describe("extension connected window", () => {
  it("is connected within 14 days", () => {
    expect(isExtensionConnected(NOW - 13 * DAY, NOW)).toBe(true);
    expect(isExtensionConnected(NOW - 14 * DAY, NOW)).toBe(true);
    expect(isExtensionConnected(NOW - 15 * DAY, NOW)).toBe(false);
  });
  it("is not connected without a sighting", () => {
    expect(isExtensionConnected(null, NOW)).toBe(false);
    expect(isExtensionConnected(0, NOW)).toBe(false);
  });
});

describe("snooze backoff", () => {
  it("goes 3, 7, 30 days and stays at 30", () => {
    expect([0, 1, 2, 3, 9].map(snoozeDays)).toEqual([3, 7, 30, 30, 30]);
  });
  it("applies the step and counts the snooze", () => {
    const a = snoozeNudge(EMPTY_NUDGE_STATE, NOW);
    expect(a).toMatchObject({ snoozes: 1, snoozedUntil: NOW + 3 * DAY });
    const b = snoozeNudge(a, NOW + 3 * DAY);
    expect(b).toMatchObject({ snoozes: 2, snoozedUntil: NOW + 10 * DAY });
    expect(snoozeNudge(b, NOW).snoozedUntil).toBe(NOW + 30 * DAY);
  });
});

describe("eligibility", () => {
  it("shows for an unlocked vault with logins and no extension", () => {
    expect(nudgeEligible(ok)).toBe(true);
  });
  it("needs a vault, unlocked, support and enough logins", () => {
    expect(nudgeEligible({ ...ok, vaultExists: false })).toBe(false);
    expect(nudgeEligible({ ...ok, unlocked: false })).toBe(false);
    expect(nudgeEligible({ ...ok, supported: false })).toBe(false);
    expect(nudgeEligible({ ...ok, loginCount: MIN_LOGINS - 1 })).toBe(false);
    expect(nudgeEligible({ ...ok, loginCount: MIN_LOGINS })).toBe(true);
  });
  it("stays away when the extension was seen live or in an earlier run", () => {
    expect(nudgeEligible({ ...ok, liveLastSeen: NOW - DAY })).toBe(false);
    expect(nudgeEligible({ ...ok, state: { ...EMPTY_NUDGE_STATE, lastSeen: NOW - 5 * DAY } })).toBe(false);
    expect(nudgeEligible({ ...ok, state: { ...EMPTY_NUDGE_STATE, lastSeen: NOW - 20 * DAY } })).toBe(true);
  });
  it("respects snooze until it expires", () => {
    const s = snoozeNudge(EMPTY_NUDGE_STATE, NOW);
    expect(nudgeEligible({ ...ok, state: s })).toBe(false);
    expect(nudgeEligible({ ...ok, now: NOW + 3 * DAY, state: s })).toBe(true);
  });
  it("never shows again after Don't ask again", () => {
    expect(nudgeEligible({ ...ok, now: NOW + 999 * DAY, state: dismissNudge(EMPTY_NUDGE_STATE) })).toBe(false);
  });
});

describe("withLastSeen", () => {
  it("only moves forward and ignores junk", () => {
    const a = withLastSeen(EMPTY_NUDGE_STATE, 100);
    expect(a.lastSeen).toBe(100);
    expect(withLastSeen(a, 50)).toBe(a);
    expect(withLastSeen(a, null)).toBe(a);
    expect(withLastSeen(a, 200).lastSeen).toBe(200);
  });
});

describe("storage", () => {
  beforeEach(() => localStorage.clear());
  it("round-trips snooze, dismiss and reset", () => {
    expect(readNudgeState()).toEqual(EMPTY_NUDGE_STATE);
    snoozeExtensionNudge(NOW);
    expect(readNudgeState()).toMatchObject({ snoozes: 1, snoozedUntil: NOW + 3 * DAY });
    dismissExtensionNudge();
    expect(readNudgeState().dismissed).toBe(true);
    resetExtensionNudge();
    expect(readNudgeState()).toMatchObject({ dismissed: false, snoozes: 0, snoozedUntil: null });
  });
  it("records the newest sighting", () => {
    recordExtensionSeen(10);
    recordExtensionSeen(5);
    expect(readNudgeState().lastSeen).toBe(10);
  });
  it("survives corrupt storage", () => {
    localStorage.setItem("pref:extensionNudge", "{nope");
    expect(readNudgeState()).toEqual(EMPTY_NUDGE_STATE);
  });
});
