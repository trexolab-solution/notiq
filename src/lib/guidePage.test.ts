// @vitest-environment node
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { GUIDE_CHAPTERS } from "../config/guide";

describe("the Guide on the website (docs/guide.html)", () => {
  it("is built from the same chapters as the app (run `node scripts/build-guide.mjs` after changing src/config/guide.ts)", () => {
    const r = spawnSync(process.execPath, ["scripts/build-guide.mjs", "--check"], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("has a section, a how-to for search engines and a link in the sitemap for every chapter or the page itself", () => {
    const html = readFileSync("docs/guide.html", "utf8");
    for (const c of GUIDE_CHAPTERS) {
      expect(html, c.id).toContain(`id="${c.id}"`);
      expect(html, c.id).toContain(`"@id": "https://trexolab-solution.github.io/notiq/guide.html#${c.id}"`);
    }
    expect(readFileSync("docs/sitemap.xml", "utf8")).toContain("/notiq/guide.html");
    expect(readFileSync("docs/index.html", "utf8")).toContain('href="guide.html"');
    expect(readFileSync("README.md", "utf8")).toContain("guide.html");
  });

  it("makes the page's structured data valid JSON, and keeps the home page's FAQ text and markup in step", () => {
    const grab = (file: string) => [...readFileSync(file, "utf8").matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    expect(grab("docs/guide.html")[0]["@graph"].filter((n: { "@type": string }) => n["@type"] === "HowTo")).toHaveLength(GUIDE_CHAPTERS.length);
    const home = readFileSync("docs/index.html", "utf8");
    const faq = grab("docs/index.html")[0]["@graph"].find((n: { "@type": string }) => n["@type"] === "FAQPage").mainEntity;
    expect(faq.length).toBe((home.match(/class="faq-item"/g) ?? []).length);
  });
});
