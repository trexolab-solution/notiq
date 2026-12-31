#!/usr/bin/env node
// Builds the GitHub release body for a tag from release-notes/<version>.md, and refuses to go on when the note is
// missing or empty: every release has a real note (shown in the update dialog), never the installer help alone.
//
//   node scripts/release-notes.mjs v0.22.0
//
// In GitHub Actions the body goes to the step output `body`; run by hand it is printed.
// NOTIQ_NOTES_DIR changes where the notes are read from (tests).

import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const FOOTER = [
  "Download the installer for your platform below: Windows (.exe or .msi) or Linux (AppImage, .deb or .rpm). There is no macOS installer yet; build from source.",
  "The notiq-autofill zips are the browser extension, which Notiq can also install for you from Settings → Vault → Browser autofill. The android-arm64 APK, when attached, is the view-and-copy phone app.",
  "Website: https://trexolab-solution.github.io/notiq/",
].join("\n\n");

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

const tag = process.argv[2] ?? "";
const version = tag.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`"${tag}" is not a version tag like v1.2.3.`);

import { checkHighlights } from "./check-highlights.mjs";
if (!process.env.NOTIQ_NOTES_DIR) checkHighlights(version);

const dir = process.env.NOTIQ_NOTES_DIR ?? join(dirname(fileURLToPath(import.meta.url)), "..", "release-notes");
let text;
try {
  text = readFileSync(join(dir, `${version}.md`), "utf8").replace(/\r\n/g, "\n").trim();
} catch {
  fail(`release-notes/${version}.md is missing. Write the release note (see release-notes/TEMPLATE.md) before tagging.`);
}

const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
const bullets = lines.filter((l) => /^[-*]\s+/.test(l));
const summary = lines.filter((l) => !/^[-*]\s+/.test(l));
if (summary.length !== 1) fail(`release-notes/${version}.md needs exactly one summary line before the bullets (found ${summary.length}).`);
if (lines[0] !== summary[0]) fail(`release-notes/${version}.md must start with the summary line.`);
if (summary[0].length > 140) fail("The summary line is longer than 140 characters.");
if (bullets.length < 1 || bullets.length > 8) fail(`release-notes/${version}.md needs 1 to 8 bullets (found ${bullets.length}).`);
if (bullets.some((b) => b.length > 300)) fail("A bullet is longer than 300 characters.");
if (/todo|tbd|lorem|xxx/i.test(text)) fail("The release note still has a placeholder in it.");
if (/^\s*-{3,}\s*$/m.test(text)) fail("The release note must not contain a --- line: it ends the part shown in the update dialog.");

const body = `${text}\n\n---\n\n${FOOTER}\n`;

if (process.env.GITHUB_OUTPUT) {
  const eof = `NOTES_${randomBytes(8).toString("hex")}`;
  appendFileSync(process.env.GITHUB_OUTPUT, `body<<${eof}\n${body}${eof}\n`);
  console.log(`Release note for ${version}: ${bullets.length} bullets.`);
} else {
  process.stdout.write(body);
}
