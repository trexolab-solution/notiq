/**
 * A released Notiq has no developer tools for its pages: nobody at the PC can open an inspector on the unlocked app.
 * Tauri turns them on only in a debug build (`tauri dev`), unless one of the things checked here changes that.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const filesIn = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesIn(join(dir, e.name)) : [join(dir, e.name)]));
const withoutComments = (toml: string) => toml.split("\n").map((l) => l.replace(/(^|\s)#.*$/, "")).join("\n");

describe("developer tools stay off in a release", () => {
  it("the Rust package never enables Tauri's devtools feature", () => {
    expect(withoutComments(read("src-tauri/Cargo.toml"))).not.toMatch(/devtools/i);
  });

  it("no window or config turns them on", () => {
    const configs = readdirSync("src-tauri").filter((f) => /^tauri.*\.(json|json5|toml)$/i.test(f));
    expect(configs).toContain("tauri.conf.json");
    for (const f of configs) expect(read(join("src-tauri", f)), f).not.toMatch(/devtools/i);
  });

  it("neither the Rust code nor the web code opens them", () => {
    const rust = filesIn("src-tauri/src").filter((f) => f.endsWith(".rs"));
    expect(rust.length).toBeGreaterThan(10);
    for (const f of rust) expect(read(f), f).not.toMatch(/open_devtools|\.devtools\s*\(\s*true/);
    const web = filesIn("src").filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f));
    for (const f of web) expect(read(f), f).not.toMatch(/devtools:\s*true|openDevtools|toggle_devtools|toggle-devtools/i);
  });

  it("releases are built as release builds, without extra features", () => {
    const workflow = read(".github/workflows/release.yml");
    expect(workflow).toContain("tauri-apps/tauri-action");
    expect(workflow).not.toMatch(/--debug\b|devtools|--features|includeDebug:\s*true/i);
  });
});
