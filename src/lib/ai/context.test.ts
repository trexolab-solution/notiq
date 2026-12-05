import { describe, it, expect, vi } from "vitest";
import type * as monacoNs from "monaco-editor";

// client.ts imports the store (localStorage at load) and the Tauri bridge; the text helpers need neither.
vi.mock("../../store", () => ({ useAppStore: { getState: () => ({}) } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../tauriWindow", () => ({ isTauri: false }));

import { buildContext, lineMode, worthCompleting } from "./context";
import { buildAutocompleteMessages } from "./prompts";
import { cleanCompletion } from "./client";
import { isBenignEmptyAnswer } from "./errors";

/** A minimal text model over `text`; the cursor is where `|` is. */
function at(text: string, languageId: string) {
  const lines = text.replace("|", "\u0000").split("\n");
  const lineNumber = lines.findIndex((l) => l.includes("\u0000")) + 1;
  const column = lines[lineNumber - 1].indexOf("\u0000") + 1;
  const clean = lines.map((l) => l.replace("\u0000", ""));
  const offset = (ln: number, col: number) => clean.slice(0, ln - 1).reduce((n, l) => n + l.length + 1, 0) + col - 1;
  const all = clean.join("\n");
  const model = {
    getLineCount: () => clean.length,
    getLineContent: (n: number) => clean[n - 1],
    getLineMaxColumn: (n: number) => clean[n - 1].length + 1,
    getLanguageId: () => languageId,
    getValueInRange: (r: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }) =>
      all.slice(offset(r.startLineNumber, r.startColumn), offset(r.endLineNumber, r.endColumn)),
  } as unknown as monacoNs.editor.ITextModel;
  return buildContext(model, { lineNumber, column }, 40);
}

describe("buildContext: what kind of file it is", () => {
  it("treats a markdown note as a note, with markdown line kinds", () => {
    const c = at("# Title|", "markdown");
    expect(c.isCode).toBe(false);
    expect(c.lineKind).toBe("heading");
    expect(c.fenceLang).toBeNull();
  });

  it("treats a source file as code in its own language", () => {
    const c = at("def run(x):\n    return x +|", "python");
    expect(c.isCode).toBe(true);
    expect(c.fenceLang).toBe("python");
    expect(c.lineKind).toBe("code");
  });

  it("does not mistake a # comment in code for a heading", () => {
    expect(at("# a comment|", "python").lineKind).toBe("code");
  });

  it("keeps using the ``` fence language inside a markdown note", () => {
    const c = at("```js\nconst a = |\n```", "markdown");
    expect(c.isCode).toBe(false);
    expect(c.fenceLang).toBe("js");
  });
});

describe("lineMode in code", () => {
  it("continues an unfinished line", () => {
    expect(lineMode(at("const total = a +|", "typescript"))).toBe("continue");
  });
  it("starts a new line after a finished statement", () => {
    expect(lineMode(at("const total = a + b;|", "typescript"))).toBe("fresh");
    expect(lineMode(at("function f() {|", "typescript"))).toBe("fresh");
  });
});

describe("worthCompleting", () => {
  it("skips a cursor in the middle of a word or right before one", () => {
    expect(worthCompleting(at("hel|lo world", "markdown"))).toBe(false);
    expect(worthCompleting(at("hello |world", "markdown"))).toBe(false);
  });
  it("allows the end of a line and a spot before a closing bracket or space", () => {
    expect(worthCompleting(at("hello world|", "markdown"))).toBe(true);
    expect(worthCompleting(at("call(a, |)", "typescript"))).toBe(true);
    expect(worthCompleting(at("hello| world", "markdown"))).toBe(true);
  });
});

describe("autocomplete prompt", () => {
  const base = { prefix: "x", suffix: "", inMermaid: false };
  it("names the file language for a source file, not a markdown note", () => {
    const c = at("const a = |", "typescript");
    const { system, user } = buildAutocompleteMessages({ ...c, noteTitle: "app.ts", mode: lineMode(c) });
    expect(system).toContain("source file");
    expect(system).toContain("typescript");
    expect(system).not.toContain("markdown note editor");
    expect(user).toContain("File: app.ts");
    expect(user).toContain("in a typescript file");
  });
  it("keeps the note wording for notes", () => {
    const { system, user } = buildAutocompleteMessages({ ...base, fenceLang: null, lineKind: "text", mode: "continue", noteTitle: "Ideas" });
    expect(system).toContain("markdown note editor");
    expect(user).toContain("Note title: Ideas");
  });
});

describe("cleanCompletion: a cut-off answer", () => {
  it("drops the last, probably cut, word of one line", () => {
    expect(cleanCompletion("the quick brown fo", "", "", { sameLine: true, truncated: true })).toBe("the quick brown");
  });
  it("keeps whole lines only when several came back", () => {
    expect(cleanCompletion("one\ntwo\nthr", "", "", { truncated: true })).toBe("one\ntwo");
  });
  it("leaves an answer that ends like a finished piece", () => {
    expect(cleanCompletion("It works.", "", "", { sameLine: true, truncated: true })).toBe("It works.");
  });
  it("leaves a single word alone", () => {
    expect(cleanCompletion("word", "", "", { sameLine: true, truncated: true })).toBe("word");
  });
  it("does nothing when the answer was not cut", () => {
    expect(cleanCompletion("the quick brown fo", "", "", { sameLine: true })).toBe("the quick brown fo");
  });
});

describe("isBenignEmptyAnswer", () => {
  it("is true for an empty answer, false when thinking used the whole budget or for other errors", () => {
    expect(isBenignEmptyAnswer("empty|stop")).toBe(true);
    expect(isBenignEmptyAnswer("empty|length")).toBe(false);
    expect(isBenignEmptyAnswer("401|bad key")).toBe(false);
    expect(isBenignEmptyAnswer(new Error("network|down"))).toBe(false);
  });
});
