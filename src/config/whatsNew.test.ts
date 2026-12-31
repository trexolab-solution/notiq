import { describe, expect, it } from "vitest";
import { APP_VERSION } from "./app";
import { SLIDES_FOR, RELEASES_URL, WHATS_NEW_SLIDES, WHATS_NEW_VERSION } from "./whatsNew";

const DEMOS = ["safeSave", "fileVersions", "resumeWork", "vaultShortcuts", "fileSearch", "remoteEditor", "rememberApproval", "reconnectApproval", "rootsetup", "rootapprove", "rootagent", "accessend", "filetree", "filecopy", "refresh", "regenkey", "adminfile", "sshfix", "online", "dashboard", "dualpane", "qrscan", "switcher", "backlinks", "providers", "autocomplete", "tunnels", "terminal", "approve", "tunnel", "files", "update", "editor", "vault", "servers", "autofill", "share"];
const NEW = WHATS_NEW_SLIDES.filter((s) => s.group === "new");
const ALSO = WHATS_NEW_SLIDES.filter((s) => s.group === "also");

describe("What's New slides", () => {
  it("are for this version and link to the releases page", () => {
    expect(SLIDES_FOR).toBe(APP_VERSION);
    expect(WHATS_NEW_VERSION).toBe(APP_VERSION);
    expect(RELEASES_URL).toBe("https://github.com/trexolab-solution/notiq/releases");
  });

  it("show this release first (1 to 6 slides) and then recap the older features, each with its own animated picture", () => {
    expect(NEW.length).toBeGreaterThanOrEqual(1);
    expect(NEW.length).toBeLessThanOrEqual(6);
    expect(ALSO.length).toBeGreaterThanOrEqual(4);
    expect(WHATS_NEW_SLIDES.slice(0, NEW.length).every((s) => s.group === "new")).toBe(true);
    expect(new Set(WHATS_NEW_SLIDES.map((s) => s.demo)).size).toBe(WHATS_NEW_SLIDES.length);
    const ids = new Set<string>();
    for (const s of WHATS_NEW_SLIDES) {
      expect(ids.has(s.id), `duplicate id ${s.id}`).toBe(false);
      ids.add(s.id);
      expect(DEMOS).toContain(s.demo);
      expect(s.title.trim().length).toBeGreaterThan(5);
      expect(s.title.length).toBeLessThanOrEqual(60);
      expect(s.body.trim().length).toBeGreaterThan(30);
      expect(s.body.length).toBeLessThanOrEqual(260);
      expect(`${s.title} ${s.body}`).not.toMatch(/undefined|TODO|lorem/i);
      expect(`${s.title} ${s.body}`).not.toMatch(/[<>`]/);
    }
  });

  it("only name made-up servers", () => {
    const text = JSON.stringify(WHATS_NEW_SLIDES);
    expect(text).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/);
  });
});
