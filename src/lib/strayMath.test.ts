import { describe, expect, it } from "vitest";
import { escapeStrayMath } from "./strayMath";

describe("escapeStrayMath", () => {
  it("leaves a closed block alone", () => {
    const md = "a\n\n$$\nx^2\n$$\n\nb";
    expect(escapeStrayMath(md)).toBe(md);
  });
  it("escapes a $$ with no partner before a blank line, and still pairs the next block", () => {
    expect(escapeStrayMath("x\n$$\n\n# T\n\n$$\ny\n$$")).toBe("x\n\\$\\$\n\n# T\n\n$$\ny\n$$");
  });
  it("does not look inside code blocks", () => {
    const md = "```\n$$\n\n```";
    expect(escapeStrayMath(md)).toBe(md);
  });
});
