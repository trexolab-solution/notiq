import type * as monacoNs from "monaco-editor";
import { useAppStore } from "../../store";
import { aiBlockedFor, tabOfModel } from "./access";
import { aiComplete, cancelAiRequest, cleanCompletion, ensureMermaidBlock, stripCodeFences } from "./client";
import { buildAutocompleteMessages, buildDiagramMessages, detectDiagramIntent, fixMermaidSystem } from "./prompts";
import { buildContext, lineMode, worthCompleting } from "./context";
import { aiActivity } from "./activity";
import { validateMermaid } from "./mermaid";
import { isBenignEmptyAnswer, mapAiError } from "./errors";
import { toast } from "../toast";

let registered = false;
/** The last autocomplete failure shown: autocomplete runs on every pause, so each problem is said once. */
let reported = "";

/** A failed suggestion is otherwise invisible ("autocomplete does nothing"). */
function reportOnce(error: unknown): void {
  const message = mapAiError(error);
  if (message === reported) return;
  reported = message;
  toast.warning(`AI autocomplete: ${message}`, {
    source: "AI", actions: [{ label: "Open Settings", onClick: () => useAppStore.getState().openSettings("ai") }],
  });
}

/**
 * Register the AI inline-completions (ghost-text) provider exactly once for the
 * given monaco instance. Reads live settings on each request, so it is a no-op
 * (zero network) whenever AI or autocomplete is disabled.
 */
export function ensureInlineProvider(monaco: typeof monacoNs): void {
  if (registered) return;
  registered = true;

  const provider: monacoNs.languages.InlineCompletionsProvider = {
    async provideInlineCompletions(model, position, context, token) {
      const s = useAppStore.getState();
      const empty = { items: [] };
      if (!s.aiEnabled || !s.aiAutocompleteEnabled || !s.aiModel) return empty;
      // Vault notes never leave the device — no autocomplete requests for them.
      if (aiBlockedFor(model)) return empty;

      const isExplicit =
        context.triggerKind === monaco.languages.InlineCompletionTriggerKind.Explicit;
      if (s.aiTriggerMode === "manual" && !isExplicit) return empty;

      // Debounce automatic triggers; bail if Monaco cancels (user kept typing).
      if (!isExplicit) {
        const debounceMs = Number.isFinite(s.aiDebounceMs) ? Math.max(0, s.aiDebounceMs) : 400;
        const cancelled = await sleepCancellable(debounceMs, token);
        if (cancelled || token.isCancellationRequested) return empty;
      }

      // Again after the wait: the tab on screen, or what this text belongs to, may have changed meanwhile.
      if (aiBlockedFor(model)) return empty;

      const ctx = buildContext(model, position, s.aiContextLines);
      if (!ctx.prefix.trim() && !ctx.suffix.trim()) return empty;
      // Automatic suggestions skip cursors inside or right before a word; Alt+\ always asks.
      if (!isExplicit && !worthCompleting(ctx)) return empty;

      // Note title gives the model topic awareness for better continuations.
      // The title of the tab this text belongs to, never of whichever tab is on screen now.
      const now = useAppStore.getState();
      const ownTab = tabOfModel(model) ?? now.tabs.find((t) => t.id === now.activeTabId);
      const noteTitle = ownTab && ownTab.title !== "Untitled" ? ownTab.title : undefined;

      // ── Diagram intent: user asked for a visual/chart → emit a whole ```mermaid
      // block (the app renders Mermaid, so we always answer in Mermaid). Detected
      // from the last non-empty line when the cursor is at a line boundary.
      const intentLine = lastNonEmptyLine(ctx.prefix);
      // Only on an explicit request: a whole diagram is a big answer and must never spend quota just because the
      // word "chart" ended a line.
      const diagramMode =
        isExplicit && !ctx.inMermaid && !ctx.fenceLang &&
        (ctx.atLineEnd || ctx.atLineStart) &&
        detectDiagramIntent(intentLine);

      // Typing on cancels the suggestion; the backend must not pay for another try of it.
      const requestId = crypto.randomUUID();
      token.onCancellationRequested(() => cancelAiRequest(requestId));

      let insertText: string;

      if (diagramMode) {
        const { system, user } = buildDiagramMessages(ctx.prefix.slice(-2000), noteTitle);
        let block: string | null = null;
        try {
          block = await trackCancellable(token, async () => {
            const raw = await aiComplete(
              [{ role: "system", content: system }, { role: "user", content: user }],
              { maxTokens: 700, temperature: 0.2, requestId },
            );
            let b = ensureMermaidBlock(raw);
            // Validate; on a parse error, do one repair pass so we never insert a
            // diagram that renders an error box.
            const err = await validateMermaid(stripCodeFences(b));
            if (err) {
              const fixRaw = await aiComplete(
                [
                  { role: "system", content: fixMermaidSystem() },
                  { role: "user", content: `Mermaid code:\n${stripCodeFences(b)}\n\nParser error:\n${err}\n\nReturn corrected Mermaid only (no fences).` },
                ],
                { maxTokens: 700, temperature: 0.1, requestId },
              );
              b = ensureMermaidBlock(fixRaw);
            }
            return b;
          });
        } catch (e) { block = null; if (!token.isCancellationRequested && !isBenignEmptyAnswer(e)) reportOnce(e); }
        if (block == null || token.isCancellationRequested) return empty;
        // Separate the block from preceding text with a blank line when needed.
        const lead = ctx.lineBefore.trim() !== "" ? "\n\n" : "";
        insertText = lead + block;
      } else {
        // Structural mode decides exactly how the completion should join the text.
        const mode = lineMode(ctx);
        const { system, user } = buildAutocompleteMessages({ ...ctx, noteTitle, mode });

        const flags: { sameLine?: boolean; singleLine?: boolean; newLine?: boolean } =
          mode === "inline"        ? { sameLine: true, singleLine: true } :
          mode === "continue"      ? { sameLine: true } :
          mode === "heading-body"  ? { newLine: true } :
          mode === "list-item"     ? { newLine: true } :
          /* fresh */                {};
        const maxTokens =
          mode === "inline" ? 60 : mode === "list-item" ? 80 : mode === "continue" ? 120 : 160;

        let out: string | null = null;
        try {
          out = await trackCancellable(token, () =>
            aiComplete([{ role: "system", content: system }, { role: "user", content: user }],
              { maxTokens, temperature: ctx.fenceLang || ctx.inMermaid ? 0.15 : 0.3, requestId }),
          );
        } catch (e) { out = null; if (!token.isCancellationRequested && !isBenignEmptyAnswer(e)) reportOnce(e); }
        if (out == null || token.isCancellationRequested) return empty;

        // About 3+ characters per token: an answer this long almost certainly stopped at the cap, mid-thought.
        const truncated = out.length >= maxTokens * 3;
        insertText = cleanCompletion(out, ctx.prefix, ctx.suffix, { ...flags, truncated });
      }

      if (!insertText) return empty;
      reported = ""; // it works again: a later failure is news

      return {
        items: [
          {
            insertText,
            range: new monaco.Range(
              position.lineNumber,
              position.column,
              position.lineNumber,
              position.column,
            ),
          },
        ],
      };
    },
    disposeInlineCompletions() {
      /* nothing to dispose */
    },
  };

  // Register for ALL languages ("*") so autocomplete works in any file open in
  // the editor (code files, configs, etc.), not just markdown/plaintext notes.
  // The provider already adapts its prompt to the language / code-fence context.
  monaco.languages.registerInlineCompletionsProvider("*", provider);
}

/** The last line in `text` that has non-whitespace content (or ""). */
function lastNonEmptyLine(text: string): string {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() !== "") return lines[i];
  }
  return "";
}

/**
 * Like `aiActivity.track`, but ends the activity the instant Monaco cancels the
 * request (the user kept typing). The busy indicator clears immediately and the
 * superseded suggestion is abandoned — the professional "type-to-cancel" feel.
 * The underlying HTTP call may still run to completion in the background; its
 * result is discarded by the `token.isCancellationRequested` checks at the call
 * sites, so it never reaches the editor.
 */
function trackCancellable<T>(token: monacoNs.CancellationToken, fn: () => Promise<T>): Promise<T> {
  aiActivity.start();
  let ended = false;
  const endOnce = () => { if (!ended) { ended = true; aiActivity.end(); } };
  const sub = token.onCancellationRequested(endOnce);
  return fn().finally(() => { sub.dispose(); endOnce(); });
}

/** Resolves false after `ms`, or true immediately if the token is cancelled. */
function sleepCancellable(ms: number, token: monacoNs.CancellationToken): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      sub.dispose();
      resolve(false);
    }, ms);
    const sub = token.onCancellationRequested(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}
