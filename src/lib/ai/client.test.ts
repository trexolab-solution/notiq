import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";

// client.ts imports the Zustand store (which touches localStorage at module load)
// and the Tauri bridge. None of that is needed to exercise the pure text helpers,
// so stub those modules out before importing the unit under test.
const storeState = {
  aiProvider: "cloud", aiModel: "test-model",
  aiFallbackProvider: "none", aiFallbackModel: "",
};
vi.mock("../../store", () => ({
  useAppStore: { getState: () => storeState },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../tauriWindow", () => ({ isTauri: false }));

// Clear localStorage before tests to avoid interference with providerRegistry
beforeAll(() => {
  try { localStorage.clear(); } catch {}
});

import { invoke } from "@tauri-apps/api/core";
import {
  stripCodeFences,
  cleanCompletion,
  ensureMermaidBlock,
  baseUrlFor,
  aiComplete,
  cancelAiRequest,
} from "./client";

// baseUrlFor now uses providerRegistry which loads from localStorage.
// In test environment localStorage is empty, so only built-ins are registered.
// The constants are still exported for reference but the function uses the registry.
const LOCAL_BASE = "http://localhost:11434/v1";
const CLOUD_BASE = "https://ollama.com/v1";
const OPENROUTER_BASE = "https://openrouter.ai/api/v1";

describe("baseUrlFor", () => {
  it("maps provider to the right base URL via registry", () => {
    expect(baseUrlFor("local")).toBe(LOCAL_BASE);
    expect(baseUrlFor("cloud")).toBe(CLOUD_BASE);
    expect(baseUrlFor("openrouter")).toBe(OPENROUTER_BASE);
  });
});

describe("a cancelled request", () => {
  afterEach(() => { storeState.aiFallbackProvider = "none"; storeState.aiFallbackModel = ""; vi.mocked(invoke).mockReset(); });

  it("sends nothing for a follow-up that reuses its id", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    cancelAiRequest("r-2");
    vi.mocked(invoke).mockClear();
    await expect(aiComplete([{ role: "user", content: "diagram" }], { requestId: "r-2" })).rejects.toBe("cancelled");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("is not handed to the fallback provider when its first try fails afterwards", async () => {
    storeState.aiFallbackProvider = "local";
    storeState.aiFallbackModel = "other";
    const sent: string[] = [];
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd !== "ai_complete") return undefined;
      sent.push(cmd);
      cancelAiRequest("r-1"); // the user typed on while the request was out
      throw "429|slow down";
    });
    await expect(aiComplete([{ role: "user", content: "note text" }], { requestId: "r-1" })).rejects.toBe("429|slow down");
    expect(sent).toHaveLength(1);
  });
});

describe("the provider hint reaches the backend under the name Tauri expects", () => {
  afterEach(() => vi.mocked(invoke).mockReset());

  it("sends providerHint (camelCase), never provider_hint", async () => {
    vi.mocked(invoke).mockResolvedValue("ok");
    await aiComplete([], { provider: "openrouter" });
    const args = vi.mocked(invoke).mock.calls[0][1] as Record<string, unknown>;
    expect(args.providerHint).toBe("openrouter");
    expect("provider_hint" in args).toBe(false);
  });
});

describe("aiComplete fallback", () => {
  afterEach(() => {
    storeState.aiFallbackProvider = "none";
    storeState.aiFallbackModel = "";
    vi.mocked(invoke).mockReset();
  });

  it("does not retry when no fallback is configured", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("401|invalid key"));
    await expect(aiComplete([])).rejects.toThrow("401|invalid key");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("retries once against the fallback provider on a qualifying error", async () => {
    storeState.aiFallbackProvider = "openrouter";
    storeState.aiFallbackModel = "fallback-model";
    vi.mocked(invoke).mockRejectedValueOnce(new Error("429|rate limited")).mockResolvedValueOnce("ok");
    const onFallback = vi.fn();
    await expect(aiComplete([], { onFallback })).resolves.toBe("ok");
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(onFallback).toHaveBeenCalledWith({ provider: "openrouter", model: "fallback-model" });
  });

  it("does not retry non-fallback-worthy errors (e.g. network)", async () => {
    storeState.aiFallbackProvider = "openrouter";
    storeState.aiFallbackModel = "fallback-model";
    vi.mocked(invoke).mockRejectedValueOnce(new Error("network|offline"));
    await expect(aiComplete([])).rejects.toThrow("network|offline");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("skips fallback entirely when noFallback is set", async () => {
    storeState.aiFallbackProvider = "openrouter";
    storeState.aiFallbackModel = "fallback-model";
    vi.mocked(invoke).mockRejectedValueOnce(new Error("401|invalid key"));
    await expect(aiComplete([], { noFallback: true })).rejects.toThrow("401|invalid key");
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe("stripCodeFences", () => {
  it("unwraps a fenced block with a language tag", () => {
    expect(stripCodeFences("```js\nconsole.log(1)\n```")).toBe("console.log(1)");
  });
  it("unwraps a bare fenced block", () => {
    expect(stripCodeFences("```\nfoo\n```")).toBe("foo");
  });
  it("leaves unfenced text untouched (trimmed)", () => {
    expect(stripCodeFences("  hello  ")).toBe("hello");
  });
});

describe("cleanCompletion", () => {
  it("removes the cursor marker", () => {
    expect(cleanCompletion("ab<|cursor|>cd", "", "")).toBe("abcd");
  });

  it("strips a stray code fence", () => {
    expect(cleanCompletion("```\nfoo\n```", "", "")).toBe("foo");
  });

  it("keeps only the first line in singleLine mode", () => {
    expect(cleanCompletion("line1\nline2", "", "", { singleLine: true })).toBe("line1");
  });

  it("drops a leading newline in sameLine mode", () => {
    expect(cleanCompletion("\n  continued", "", "", { sameLine: true })).toBe("continued");
  });

  it("trims completion text that duplicates the tail of the prefix", () => {
    expect(cleanCompletion("value = 5", "const value", "")).toBe(" = 5");
  });

  it("forces a leading newline in newLine mode", () => {
    expect(cleanCompletion("next", "# Heading", "", { newLine: true })).toBe("\nnext");
  });
});

describe("ensureMermaidBlock", () => {
  it("wraps raw mermaid code in a fenced block", () => {
    expect(ensureMermaidBlock("graph TD\nA-->B")).toBe("```mermaid\ngraph TD\nA-->B\n```");
  });

  it("preserves an existing mermaid fence", () => {
    const block = "```mermaid\ngraph TD; A-->B\n```";
    expect(ensureMermaidBlock(block)).toBe(block);
  });

  it("re-tags a generic fence as mermaid", () => {
    expect(ensureMermaidBlock("```\ngraph TD; A-->B\n```")).toBe(
      "```mermaid\ngraph TD; A-->B\n```",
    );
  });
});
