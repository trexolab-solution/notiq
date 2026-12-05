import { describe, expect, it, vi, beforeEach } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

// ── Shared fakes ────────────────────────────────────────────────────────────
const mem = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage ??= {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
};

const state = {
  tabs: [] as Array<Record<string, unknown>>,
  activeTabId: "t1" as string | null,
  aiEnabled: true,
  aiModel: "m",
};
vi.mock("../../store", () => ({ useAppStore: { getState: () => state } }));
const aiComplete = vi.fn(async () => "graph TD; A-->B");
vi.mock("./client", () => ({
  aiComplete, aiCompleteStream: vi.fn(), cancelAiRequest: vi.fn(),
  stripCodeFences: (s: string) => s,
}));
const validateMermaid = vi.fn<(code: string) => Promise<string | null>>();
vi.mock("./mermaid", () => ({ validateMermaid }));
vi.mock("./activity", () => ({
  aiActivity: { start: vi.fn(), end: vi.fn(), registerCanceler: () => () => {} },
}));
vi.mock("../toast", () => ({
  toast: { info: vi.fn(() => "id"), success: vi.fn(), warning: vi.fn(), error: vi.fn(), remove: vi.fn() },
}));

const { aiFixMermaid } = await import("./actions");
const { seedContextTabIds } = await import("../../components/ai/chat/contextFiles");
const { createCustomProviderConfig, providerRegistry } = await import("./providerRegistry");

const plain = { id: "t1", title: "Note", kind: "note", filePath: "C:/n/a.md" };
const secret = { id: "t1", title: "Bank", kind: "note", filePath: "C:/v/Bank.nqv", vaultExt: "md" };

beforeEach(() => {
  state.tabs = [plain]; state.activeTabId = "t1"; state.aiEnabled = true; state.aiModel = "m";
  aiComplete.mockClear(); validateMermaid.mockReset();
});

// ── 1. Nothing but the known callers may talk to the AI layer ───────────────
describe("only the checked callers use the AI network layer", () => {
  const root = resolve(__dirname, "../..");
  const files: string[] = [];
  (function walk(dir: string) {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) { if (name !== "node_modules") walk(full); }
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) files.push(full);
    }
  })(root);
  const rel = (f: string) => relative(root, f).split("\\").join("/");

  // Each of these checks aiBlockedFor / filters vault tabs itself (see access.ts), or sends only fixed text.
  const ALLOWED = new Set([
    "lib/ai/client.ts",
    "lib/ai/actions.ts",
    "lib/ai/inlineCompletions.ts",
    "lib/ai/verify.ts",
    "components/ai/chat/useChatStream.ts",
    "components/ui/settings/ProviderConfigCard.tsx",
    "components/ui/settings/AISettingsSection.tsx", // connection test with fixed text
  ]);

  it("aiComplete / aiCompleteStream are called only from the allowed files", () => {
    const users = files.filter((f) => /\baiComplete(Stream)?\s*\(/.test(readFileSync(f, "utf8"))).map(rel);
    const stray = users.filter((f) => !ALLOWED.has(f));
    expect(stray, `new AI caller(s) — add the vault check (aiBlockedFor), then list the file here: ${stray.join(", ")}`).toEqual([]);
  });

  it("the Tauri AI commands are invoked only from client.ts", () => {
    const users = files.filter((f) => /["'](ai_complete|ai_complete_stream)["']/.test(readFileSync(f, "utf8"))).map(rel);
    expect(users).toEqual(["lib/ai/client.ts"]);
  });
});

// ── 2. Chat context never starts with a vault tab ───────────────────────────
describe("chat context", () => {
  it("is empty when the active tab is a vault note", () => {
    state.tabs = [secret];
    expect([...seedContextTabIds()]).toEqual([]);
  });
  it("holds the active note otherwise", () => {
    expect([...seedContextTabIds()]).toEqual(["t1"]);
  });
});

// ── 3. Fix Mermaid re-checks after waiting ──────────────────────────────────
describe("aiFixMermaid", () => {
  const lines = ["```mermaid", "graph TD; A-->", "```"];
  const editor = {
    getModel: () => ({
      uri: { path: "/t1" },
      getLineCount: () => lines.length,
      getLineContent: (n: number) => lines[n - 1],
      getLineMaxColumn: (n: number) => lines[n - 1].length + 1,
      getValueInRange: (r: { startLineNumber: number; endLineNumber: number }) => lines.slice(r.startLineNumber - 1, r.endLineNumber).join("\n"),
    }),
    getPosition: () => ({ lineNumber: 2, column: 3 }),
    getSelection: () => null,
    executeEdits: vi.fn(), focus: vi.fn(),
  };

  it("sends nothing when the note became a vault note while the diagram was being checked", async () => {
    validateMermaid.mockImplementationOnce(async () => { state.tabs = [secret]; return "Parse error"; });
    await aiFixMermaid(editor as never);
    expect(aiComplete).not.toHaveBeenCalled();
  });

  it("does ask the model for an ordinary note", async () => {
    validateMermaid.mockResolvedValueOnce("Parse error").mockResolvedValue(null);
    await aiFixMermaid(editor as never);
    expect(aiComplete).toHaveBeenCalledTimes(1);
  });
});

// ── 4. Key accounts of custom providers fit the backend's allowlist ─────────
describe("custom provider key accounts", () => {
  // Mirrors `valid_account` in src-tauri/src/ai.rs.
  const accepted = (a: string) => /^custom-[a-z0-9-]+-api-key$/.test(a) && a.length <= "custom--api-key".length + 64;

  it.each(["Groq", "My LLM 2", "  LM Studio  ", "DeepSeek (beta)"])("%s", (name) => {
    const p = createCustomProviderConfig({ name, baseUrl: "https://x.example/v1", requiresApiKey: true });
    providerRegistry.syncCustom([p]);
    expect(accepted(providerRegistry.getKeyringAccount(p.id))).toBe(true);
    providerRegistry.syncCustom([]);
  });
});
