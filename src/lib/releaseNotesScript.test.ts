// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseReleaseNotes } from "./releaseNotes";

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function run(tag: string, note?: string) {
  const dir = mkdtempSync(join(tmpdir(), "notiq-notes-"));
  dirs.push(dir);
  if (note !== undefined) writeFileSync(join(dir, "9.9.9.md"), note);
  const r = spawnSync(process.execPath, ["scripts/release-notes.mjs", tag], { env: { PATH: process.env.PATH, NOTIQ_NOTES_DIR: dir }, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const GOOD = "Demo summary.\n\n- **One:** a thing you can do.\n- Fixed a small thing.\n";

describe("scripts/release-notes.mjs", () => {
  it("builds the body from the note, with the download help after a divider, and the app shows only the note", () => {
    const r = run("v9.9.9", GOOD);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Demo summary.");
    expect(r.out).toContain("\n---\n");
    expect(r.out).toContain("Download the installer");
    const shown = parseReleaseNotes(r.out);
    expect(shown.summary).toBe("Demo summary.");
    expect(shown.items).toEqual(["**One:** a thing you can do.", "Fixed a small thing."]);
  });

  it("stops the release when the note is missing, empty, a placeholder or the wrong shape", () => {
    expect(run("v9.9.9").code).toBe(1);
    expect(run("v9.9.9", "").code).toBe(1);
    expect(run("v9.9.9", "Summary.\n\n- TODO write this\n").code).toBe(1);
    expect(run("v9.9.9", "Summary only.\n").code).toBe(1);
    expect(run("v9.9.9", "- bullet first\n\nSummary.\n").code).toBe(1);
    expect(run("v9.9.9", "Summary.\n\n- a\n\n---\n\n- b\n").code).toBe(1);
    expect(run("v9.9.9", `Summary.\n\n${Array.from({ length: 9 }, (_, i) => `- n${i}`).join("\n")}\n`).code).toBe(1);
    expect(run("latest", GOOD).code).toBe(1);
  });
});
