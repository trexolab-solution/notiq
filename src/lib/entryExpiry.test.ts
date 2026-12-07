// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { cardExpiryMs, expiryOf, expirySummary, markReminderShown, parseLooseDate, reminderDue } from "./entryExpiry";

const entry = (fields: Record<string, string>) => ({ v: 1, kind: "x", title: "", fields, custom: [] });
const NOW = new Date(2026, 11, 7, 12).getTime(); // 7 Dec 2026, noon

describe("entry expiry", () => {
  afterEach(() => localStorage.clear());

  it("reads a card's MM/YY as running out when the next month begins", () => {
    expect(cardExpiryMs("12/26")).toBe(new Date(2027, 0, 1).getTime());
    expect(cardExpiryMs("13/26")).toBeNull();
    expect(cardExpiryMs("")).toBeNull();
  });

  it("reads hand-typed dates as the end of that day, and refuses vague ones", () => {
    const end = (y: number, m: number, d: number) => new Date(y, m - 1, d + 1).getTime() - 1;
    expect(parseLooseDate("2027-03-31")).toBe(end(2027, 3, 31));
    expect(parseLooseDate("2027/3/1")).toBe(end(2027, 3, 1));
    expect(parseLooseDate("31.03.2027")).toBe(end(2027, 3, 31));
    expect(parseLooseDate("31/03/2027")).toBe(end(2027, 3, 31));
    expect(parseLooseDate("Mar 31, 2027")).toBe(end(2027, 3, 31));
    expect(parseLooseDate("2027-02-30")).toBeNull();
    expect(parseLooseDate("3/4")).toBeNull();
    expect(parseLooseDate("never")).toBeNull();
  });

  it("gives cards and licenses a state, and nothing for kinds without a date", () => {
    expect(expiryOf("card", entry({ expiry: "12/26" }), NOW)?.state).toBe("soon");
    expect(expiryOf("card", entry({ expiry: "10/26" }), NOW)?.state).toBe("expired");
    expect(expiryOf("license", entry({ renews: "2028-01-01" }), NOW)?.state).toBe("ok");
    expect(expiryOf("license", entry({ renews: "" }), NOW)).toBeNull();
    expect(expiryOf("login", entry({ expiry: "12/26" }), NOW)).toBeNull();
  });

  it("sums states up and is due once a day", () => {
    expect(expirySummary(["expired", "soon", "soon"])).toBe("1 expired and 2 expiring within 30 days");
    expect(expirySummary(["soon"])).toBe("1 expiring within 30 days");
    const day = new Date(NOW);
    expect(reminderDue(day)).toBe(true);
    markReminderShown(day);
    expect(reminderDue(day)).toBe(false);
    expect(reminderDue(new Date(NOW + 86_400_000))).toBe(true);
  });
});
