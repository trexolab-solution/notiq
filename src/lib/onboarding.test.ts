// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { markSteps, progress, readOnboarding, setOnboardingDismissed, stepsSeen } from "./onboarding";

describe("onboarding checklist", () => {
  afterEach(() => localStorage.clear());

  it("ticks steps once and keeps them, ignoring unknown ones", () => {
    let events = 0;
    const on = () => events++;
    window.addEventListener("onboarding:changed", on);
    markSteps(["vault", "login"], 100);
    markSteps(["vault"], 200); // already ticked: nothing written
    window.removeEventListener("onboarding:changed", on);
    expect(events).toBe(1);
    expect(readOnboarding().done).toEqual({ vault: 100, login: 100 });
    localStorage.setItem("pref:onboarding", JSON.stringify({ done: { vault: 1, bogus: 2, sync: "x" }, dismissed: "yes" }));
    expect(readOnboarding()).toEqual({ done: { vault: 1 }, dismissed: false });
    localStorage.setItem("pref:onboarding", "{broken");
    expect(readOnboarding()).toEqual({ done: {}, dismissed: false });
  });

  it("counts progress and remembers hiding", () => {
    expect(progress(readOnboarding())).toEqual({ done: 0, total: 7, complete: false });
    markSteps(["vault", "login", "server", "extension", "sync", "backup", "switcher"]);
    expect(progress(readOnboarding()).complete).toBe(true);
    setOnboardingDismissed(true);
    expect(readOnboarding().dismissed).toBe(true);
  });

  it("sees steps from what the app knows", () => {
    expect(stepsSeen({ vaultExists: true, kinds: ["md", "ssh"], extensionSeen: false, syncConfigured: true, backedUp: false }))
      .toEqual(["vault", "server", "sync"]);
    expect(stepsSeen({ vaultExists: false, kinds: [], extensionSeen: true, syncConfigured: false, backedUp: true })).toEqual(["extension", "backup"]);
  });
});
