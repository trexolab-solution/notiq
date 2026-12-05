import { describe, expect, it } from "vitest";
import { GUIDE_CHAPTERS, GUIDE_GROUPS, GUIDE_LINKS, GUIDE_SPOTS } from "./guide";

describe("Guide chapters", () => {
  it("cover every part of the app the guide promises", () => {
    const ids = GUIDE_CHAPTERS.map((c) => c.id);
    for (const want of ["editor", "vault", "sync", "phone", "ssh", "terminal-files", "own-terminal", "tunnel", "autofill", "phone-share", "ai", "safe"]) {
      expect(ids, want).toContain(want);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("have 3 to 5 short steps, each pointing at a spot the picture really draws", () => {
    for (const c of GUIDE_CHAPTERS) {
      expect(c.steps.length, c.id).toBeGreaterThanOrEqual(3);
      expect(c.steps.length, c.id).toBeLessThanOrEqual(5);
      expect(c.title.length, c.id).toBeLessThanOrEqual(40);
      expect(c.tagline.length, c.id).toBeLessThanOrEqual(70);
      const labels = new Set<string>();
      for (const s of c.steps) {
        expect(GUIDE_SPOTS[s.view], `${c.id}/${s.label}: ${s.view} has no spot ${s.spot}`).toContain(s.spot);
        expect(labels.has(s.label), `${c.id}: duplicate step ${s.label}`).toBe(false);
        labels.add(s.label);
        expect(s.label.length).toBeLessThanOrEqual(14);
        expect(s.text.length, `${c.id}/${s.label}`).toBeLessThanOrEqual(150);
        expect(s.where.length, `${c.id}/${s.label}`).toBeLessThanOrEqual(60);
        expect(`${s.text} ${s.where}`).not.toMatch(/undefined|TODO|lorem|[<>`]/i);
      }
      if (c.care) expect(c.care.length, c.id).toBeLessThanOrEqual(190);
    }
  });

  it("use made-up servers only, and links that point at this project", () => {
    const text = JSON.stringify(GUIDE_CHAPTERS);
    expect(text.replace(/127\.0\.0\.1/g, "")).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/);
    for (const u of [GUIDE_LINKS.releases, GUIDE_LINKS.phoneApk, GUIDE_LINKS.site, ...GUIDE_CHAPTERS.flatMap((c) => (c.link ? [c.link.url] : []))]) {
      expect(u).toMatch(/^https:\/\/(github\.com\/trexolab-solution\/notiq|trexolab-solution\.github\.io\/notiq)/);
    }
  });

  it("warn where it matters", () => {
    const care = (id: string) => GUIDE_CHAPTERS.find((c) => c.id === id)?.care ?? "";
    expect(care("tunnel")).toMatch(/any program or web page/i);
    expect(care("vault")).toMatch(/recovery key/i);
    expect(care("phone")).toMatch(/view and copy/i);
  });

  it("belong to a group that exists, and every group has a chapter", () => {
    const groups = new Set(GUIDE_GROUPS.map((g) => g.id));
    for (const c of GUIDE_CHAPTERS) expect(groups.has(c.group), c.id).toBe(true);
    for (const g of GUIDE_GROUPS) expect(GUIDE_CHAPTERS.some((c) => c.group === g.id), g.id).toBe(true);
  });

  it("give each step button a real target", () => {
    for (const c of GUIDE_CHAPTERS) for (const st of c.steps) {
      if (st.action?.kind === "url") expect(st.action.url, `${c.id}/${st.label}`).toMatch(/^https:\/\//);
      if (st.action) expect(st.action.label.length, `${c.id}/${st.label}`).toBeGreaterThan(3);
    }
  });
});
