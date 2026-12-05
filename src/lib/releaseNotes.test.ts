import { describe, expect, it } from "vitest";
import { inlinePieces, parseReleaseNotes } from "./releaseNotes";

describe("parseReleaseNotes", () => {
  it("splits a summary from its bullets and leaves out what follows the divider", () => {
    const body = "Faster updates.\n\n- **Auto download:** new versions arrive on their own.\n* Restart when you like.\n\n---\n\nDownload the installer below.";
    expect(parseReleaseNotes(body)).toEqual({
      summary: "Faster updates.",
      items: ["**Auto download:** new versions arrive on their own.", "Restart when you like."],
    });
  });

  it("shows an old, plain body as the summary and nothing for an empty one", () => {
    expect(parseReleaseNotes("Download the installer for your platform below.").summary).toContain("Download the installer");
    expect(parseReleaseNotes("")).toEqual({ summary: null, items: [] });
    expect(parseReleaseNotes(null)).toEqual({ summary: null, items: [] });
    expect(parseReleaseNotes("---\nonly footer")).toEqual({ summary: null, items: [] });
  });

  it("keeps it short: a few long items only", () => {
    const body = `S\n${Array.from({ length: 30 }, (_, i) => `- ${"x".repeat(900)}${i}`).join("\n")}`;
    const got = parseReleaseNotes(body);
    expect(got.items).toHaveLength(12);
    expect(got.items[0].length).toBeLessThanOrEqual(400);
  });
});

describe("inlinePieces", () => {
  it("marks bold and code and treats everything else as plain text, even markup", () => {
    expect(inlinePieces("Use **ssh** or `scp` <b>now</b>")).toEqual([
      { text: "Use ", kind: "plain" },
      { text: "ssh", kind: "bold" },
      { text: " or ", kind: "plain" },
      { text: "scp", kind: "code" },
      { text: " <b>now</b>", kind: "plain" },
    ]);
    expect(inlinePieces("plain")).toEqual([{ text: "plain", kind: "plain" }]);
  });
});
