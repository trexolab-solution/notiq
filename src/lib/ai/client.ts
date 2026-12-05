import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useAppStore } from "../../store";
import { isTauri } from "../tauriWindow";
import { CURSOR_MARKER } from "./prompts";
import { isFallbackWorthyError } from "./errors";
import type { AIProvider } from "../../types";
import { providerRegistry } from "./providerRegistry";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface CompleteOpts {
  maxTokens?: number;
  temperature?: number;
  model?: string;
  baseUrl?: string;
  /** Explicit provider for this call. Defaults to the store's default provider. */
  provider?: AIProvider;
  /** Skip the auth/quota fallback retry — used by Settings' "Test" so a masked
   *  fallback success can't hide a real failure of the provider being tested. */
  noFallback?: boolean;
  /** Names the request so `cancelAiRequest` can stop the backend from trying it again. */
  requestId?: string;
  /** Send exactly one request, even if the answer comes back empty (a connection check). */
  noRetry?: boolean;
  /** Fired once, right before a fallback retry is attempted. */
  onFallback?: (fallback: { provider: AIProvider; model: string }) => void;
}

/** Get base URL for a provider (built-in or custom) from the registry. */
export function baseUrlFor(provider: AIProvider): string {
  const config = providerRegistry.get(provider);
  if (config) return config.baseUrl;
  // Fallback for unknown providers (shouldn't happen if registry is synced)
  if (provider === "local") return "http://localhost:11434/v1";
  if (provider === "openrouter") return "https://openrouter.ai/api/v1";
  if (provider === "nvidia") return "https://integrate.api.nvidia.com/v1";
  return "https://ollama.com/v1";
}

export function currentBaseUrl(): string {
  return baseUrlFor(useAppStore.getState().aiProvider);
}

/** The configured fallback provider+model, if one is set up and it differs from
 *  whichever provider just failed (never falls back to itself). */
function resolveFallback(currentProvider: AIProvider): { provider: AIProvider; model: string } | null {
  const s = useAppStore.getState();
  const fp = s.aiFallbackProvider as AIProvider | "none";
  if (fp === "none" || fp === currentProvider || !s.aiFallbackModel) return null;
  return { provider: fp, model: s.aiFallbackModel };
}

/** Run a chat completion via the Rust backend. Throws "no-model" if unset.
 *  On an auth/quota error, transparently retries once against the configured
 *  fallback provider (unless `opts.noFallback`). */
export async function aiComplete(messages: ChatMessage[], opts: CompleteOpts = {}): Promise<string> {
  const s = useAppStore.getState();
  const provider = opts.provider ?? s.aiProvider;
  const model = opts.model ?? s.aiModel;
  if (!model) throw new Error("no-model");
  // A follow-up (a repair pass) of something the user already cancelled sends nothing.
  if (opts.requestId && cancelledRequests.has(opts.requestId)) throw "cancelled";

  const account = providerRegistry.getKeyringAccount(provider);
  // For thinking-model logic, pass built-in provider ID as hint (openrouter, etc.)
  const providerHint = ["cloud", "local", "openrouter", "nvidia"].includes(provider) ? provider : undefined;

  const call = (p: AIProvider, m: string, acct: string, hint?: string) => invoke<string>("ai_complete", {
    baseUrl: opts.baseUrl ?? baseUrlFor(p),
    model: m,
    messages,
    maxTokens: opts.maxTokens ?? 256,
    temperature: opts.temperature ?? 0.2,
    account: acct,
    providerHint: hint,
    ...(opts.requestId ? { requestId: opts.requestId } : {}),
    ...(opts.noRetry ? { noRetry: true } : {}),
  });

  try {
    return await call(provider, model, account, providerHint);
  } catch (err) {
    if (opts.noFallback) throw err;
    if (opts.requestId && cancelledRequests.has(opts.requestId)) throw err;
    const fb = resolveFallback(provider);
    if (!fb || !isFallbackWorthyError(err)) throw err;
    opts.onFallback?.(fb);
    const fbAccount = providerRegistry.getKeyringAccount(fb.provider);
    const fbHint = ["cloud", "local", "openrouter", "nvidia"].includes(fb.provider) ? fb.provider : undefined;
    return call(fb.provider, fb.model, fbAccount, fbHint);
  }
}

/** Requests the user cancelled (the latest few hundred), so nothing more is sent for them. */
const cancelledRequests = new Set<string>();

/** The user moved on: no further try is sent for this request, and no fallback gets its text. */
export function cancelAiRequest(requestId: string): void {
  if (cancelledRequests.size >= 200) cancelledRequests.clear();
  cancelledRequests.add(requestId);
  void Promise.resolve(invoke("ai_cancel", { requestId })).catch(() => {});
}

export interface StreamHandle {
  /** Resolves when the stream finishes (or rejects on error). */
  done: Promise<void>;
  /** Stop receiving tokens. The backend request may still finish in the background. */
  cancel: () => void;
}

interface StreamCallbacks {
  onToken: (token: string) => void;
  /** Called once when the stream finishes. `finishReason` is "length" when the
   *  response was cut off by the token cap, "stop" on a clean finish, etc. */
  onComplete?: (finishReason?: string) => void;
}

/**
 * Streaming chat completion via the Rust backend. Returns a handle whose `done`
 * promise settles on completion/error, and a `cancel()` that detaches the token
 * listener so no further tokens are delivered.
 */
export function aiCompleteStream(
  messages: ChatMessage[],
  opts: CompleteOpts,
  { onToken, onComplete }: StreamCallbacks,
): StreamHandle {
  const s = useAppStore.getState();
  const initialProvider = opts.provider ?? s.aiProvider;
  const initialModel = opts.model ?? s.aiModel;

  let cancelled = false;
  let unlisten: (() => void) | null = null;
  let resolveDone: (() => void) | null = null;

  let currentId = "";
  let finished = false;
  const cancel = () => {
    if (!finished && !cancelled && currentId) cancelAiRequest(currentId);
    cancelled = true;
    if (unlisten) { unlisten(); unlisten = null; }
    // Settle the promise so awaiting callers (and their finally cleanup) proceed.
    resolveDone?.();
    resolveDone = null;
  };

  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    if (!initialModel) { reject(new Error("no-model")); return; }

    // Runs one provider+model attempt. On a qualifying auth/quota error it can
    // recurse exactly once into the configured fallback (isRetry guards that).
    const attempt = (provider: AIProvider, model: string, isRetry: boolean) => {
      const requestId = crypto.randomUUID();
      currentId = requestId;

      const account = providerRegistry.getKeyringAccount(provider);
      const providerHint = ["cloud", "local", "openrouter", "nvidia"].includes(provider) ? provider : undefined;

      const unlistenPromise = listen<{ request_id: string; token: string; is_final: boolean; finish_reason?: string }>(
        "ai-stream-token",
        (event) => {
          if (cancelled || event.payload.request_id !== requestId) return;
          if (event.payload.is_final) {
            onComplete?.(event.payload.finish_reason);
            finished = true;
            cancel();
            resolve();
          } else {
            onToken(event.payload.token);
          }
        },
      );
      unlistenPromise.then((un) => {
        if (cancelled) un(); // cancelled before the listener attached
        else unlisten = un;
      });

      invoke("ai_complete_stream", {
        requestId,
        baseUrl: isRetry ? baseUrlFor(provider) : (opts.baseUrl ?? baseUrlFor(provider)),
        model,
        messages,
        maxTokens: opts.maxTokens ?? 256,
        temperature: opts.temperature ?? 0.2,
        account,
        providerHint: providerHint,
      }).catch((err) => {
        if (cancelled) return; // user cancelled — swallow
        unlistenPromise.then((un) => un()); // this attempt's listener never fired — detach it
        if (!isRetry && !opts.noFallback) {
          const fb = resolveFallback(provider);
          if (fb && isFallbackWorthyError(err)) {
            opts.onFallback?.(fb);
            attempt(fb.provider, fb.model, true);
            return;
          }
        }
        finished = true;
        cancel();
        reject(err);
      });
    };

    attempt(initialProvider, initialModel, false);
  });

  return { done, cancel };
}

export interface ModelInfo {
  id: string;
  context_length?: number;
}

/** List models from the provider's OpenAI-compatible /models endpoint, enriched
 *  with context_length where the backend can determine it. */
export async function aiListModels(provider: AIProvider, baseUrlOverride?: string): Promise<ModelInfo[]> {
  const account = providerRegistry.getKeyringAccount(provider);
  return invoke<ModelInfo[]>("ai_list_models", { baseUrl: baseUrlOverride ?? baseUrlFor(provider), account });
}

/** Get the keyring account name for a provider (built-in or custom). */
function keyringAccountFor(provider: AIProvider): string {
  return providerRegistry.getKeyringAccount(provider);
}

export async function setApiKey(provider: AIProvider, key: string): Promise<void> {
  await invoke("set_ai_api_key", { account: keyringAccountFor(provider), key });
}

export async function hasApiKey(provider: AIProvider): Promise<boolean> {
  if (!isTauri) return false;
  return invoke<boolean>("has_ai_api_key", { account: keyringAccountFor(provider) }).catch(() => false);
}

export async function clearApiKey(provider: AIProvider): Promise<void> {
  await invoke("clear_ai_api_key", { account: keyringAccountFor(provider) });
}

/** Strip a leading ```lang fence and trailing ``` from a model's output. */
export function stripCodeFences(s: string): string {
  return s
    .trim()
    .replace(/^```[a-zA-Z0-9-]*\s*\n?/, "")
    .replace(/\n?```\s*$/, "")
    .trim();
}

export interface CleanOpts {
  /** Continue on the current line — strip any leading line break(s). */
  sameLine?: boolean;
  /** Keep only the first line (for inserts in the middle of a line). */
  singleLine?: boolean;
  /** Force the completion onto a new line — prepend a line break if missing. */
  newLine?: boolean;
  /** The answer probably hit the token cap, so its end may be cut mid-word or mid-line: drop that last piece. */
  truncated?: boolean;
}

/** The end of a cut-off answer: keep whole lines, or for one line everything but the last (maybe cut) word. */
function dropPartialTail(text: string): string {
  if (/[.!?;:,)\]}>"'`]\s*$/.test(text)) return text; // it ends like a finished piece
  const nl = text.lastIndexOf("\n");
  if (nl > 0) return text.slice(0, nl);
  const m = text.match(/^([\s\S]*\S)\s+\S*$/);
  return m ? m[1] : text;
}

/**
 * Clean an inline-autocomplete completion: drop the cursor marker, unwrap a
 * stray code fence, trim text echoed from the surrounding context, and apply
 * line-awareness (same-line continuation vs. new line). Preserves a meaningful
 * leading space (for mid-word/sentence continuation).
 */
export function cleanCompletion(raw: string, prefix: string, suffix: string, opts: CleanOpts = {}): string {
  let out = raw.split(CURSOR_MARKER).join("");
  out = out.replace(/^\s*```[\w-]*\n?/, "").replace(/\n?```\s*$/, "");

  if (opts.sameLine) {
    // Continue the current line: drop a leading newline + the indentation after it.
    out = out.replace(/^[\r\n]+[ \t]*/, "");
  } else {
    // New paragraph allowed, but never more than one blank line.
    out = out.replace(/^\n{3,}/, "\n\n");
  }

  if (opts.singleLine) {
    out = out.split(/\r?\n/)[0];
  }

  if (opts.truncated) out = dropPartialTail(out);

  out = trimStartOverlap(out, prefix);
  out = trimEndOverlap(out, suffix);
  out = trimSuffixOverlapLines(out, suffix);
  out = out.replace(/[ \t\r\n]+$/, "");

  // Force a new line when the cursor context demands it (heading body / next list item).
  if (opts.newLine && out && !out.startsWith("\n")) out = "\n" + out;
  return out;
}

/**
 * Normalize a model's diagram output into exactly one ```mermaid fenced block.
 * Handles: a proper ```mermaid block, a generic ``` block, or raw mermaid code.
 */
export function ensureMermaidBlock(raw: string): string {
  let out = raw.split(CURSOR_MARKER).join("").trim();
  const fenced = out.match(/```mermaid[\s\S]*?```/i);
  if (fenced) return fenced[0].trim();
  // Strip any stray outer fence, then wrap the inner code.
  const inner = out.replace(/^```[\w-]*\s*\n?/, "").replace(/\n?```\s*$/, "").trim();
  return "```mermaid\n" + inner + "\n```";
}

/** Remove the leading part of `text` that duplicates the tail of `prefix`. */
function trimStartOverlap(text: string, prefix: string): string {
  const max = Math.min(prefix.length, 120);
  for (let len = max; len >= 4; len--) {
    if (text.startsWith(prefix.slice(-len))) return text.slice(len);
  }
  return text;
}

/** Remove the trailing part of `text` that duplicates the head of `suffix`. */
function trimEndOverlap(text: string, suffix: string): string {
  const head = suffix.replace(/^\s+/, "");
  const max = Math.min(head.length, 120);
  for (let len = max; len >= 4; len--) {
    if (text.endsWith(head.slice(0, len))) return text.slice(0, text.length - len);
  }
  return text;
}

/**
 * Line-based, whitespace-tolerant dedup: drop trailing completion lines that
 * already exist as the leading lines of the suffix. Fixes the classic
 * "extra closing brackets/tags" duplication in code and structured text.
 */
function trimSuffixOverlapLines(text: string, suffix: string): string {
  if (!text.includes("\n") && !suffix.trim()) return text;
  const tLines = text.split("\n");
  const sLines = suffix.split("\n");
  let s = 0;
  while (s < sLines.length && sLines[s].trim() === "") s++; // skip blank suffix lines
  const sContent = sLines.slice(s);

  const maxK = Math.min(tLines.length, sContent.length);
  for (let k = maxK; k >= 1; k--) {
    let match = true;
    let hasContent = false;
    for (let i = 0; i < k; i++) {
      const tl = tLines[tLines.length - k + i].trim();
      const sl = sContent[i].trim();
      if (tl !== sl) { match = false; break; }
      if (tl !== "") hasContent = true;
    }
    if (match && hasContent) return tLines.slice(0, tLines.length - k).join("\n");
  }
  return text;
}
