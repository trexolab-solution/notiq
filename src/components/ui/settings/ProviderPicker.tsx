import { useRef } from "react";
import type { KeyboardEvent } from "react";
import { Check, Plus, X } from "lucide-react";
import { Tooltip } from "../Tooltip";
import type { ProviderConfig } from "../../../lib/ai/providerRegistry";

interface ProviderPickerProps {
  providers: ProviderConfig[];
  /** The default provider's id. */
  value: string;
  /** Whether a key is saved, per provider id (only providers that need one are listed). */
  keys: Record<string, boolean>;
  onChange: (id: string) => void;
  onAdd: () => void;
  /** Removes one of the user's own providers. */
  onRemove: (p: ProviderConfig) => void;
}

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

/** What a card says about a provider's readiness: a dot colour and a short word. */
function readiness(p: ProviderConfig, keys: Record<string, boolean>): { tone: "ok" | "warn" | "muted"; text: string } {
  if (!p.requiresApiKey) return { tone: "muted", text: "No key needed" };
  return keys[p.id] ? { tone: "ok", text: "Key saved" } : { tone: "warn", text: "Needs a key" };
}

const DOT = { ok: "bg-[var(--color-success)]", warn: "bg-[var(--color-warning)]", muted: "bg-[var(--color-text-muted)]" } as const;

/**
 * Providers as selectable cards: one tap makes a provider the default. Each card shows where it points and whether
 * it is ready; your own providers carry a remove button; the last card adds one.
 */
export function ProviderPicker({ providers, value, keys, onChange, onAdd, onRemove }: ProviderPickerProps) {
  const root = useRef<HTMLDivElement>(null);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = Math.max(0, providers.findIndex((p) => p.id === value));
    const n = providers.length;
    const to = e.key === "ArrowRight" || e.key === "ArrowDown" ? (i + 1) % n
      : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (i - 1 + n) % n : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(providers[to].id);
    root.current?.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus();
  };

  return (
    <div ref={root} role="radiogroup" aria-label="Default AI provider" onKeyDown={onKeyDown}
         className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {providers.map((p) => {
        const selected = p.id === value;
        const r = readiness(p, keys);
        return (
          <div key={p.id} className="relative">
            <button
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(p.id)}
              className={`flex w-full flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left cursor-pointer transition-colors ${
                selected
                  ? "border-[var(--color-primary)] bg-[var(--color-primary)]/8"
                  : "border-[var(--color-border)] bg-[var(--color-bg-tertiary)] hover:border-[var(--color-text-muted)]"
              }`}
            >
              <span className="flex items-center gap-2 pr-6">
                <span className="truncate text-[13px] font-medium text-[var(--color-text)]">{p.label}</span>
                {!p.isBuiltIn && (
                  <span className="shrink-0 rounded px-1 text-[10px] font-medium uppercase tracking-wide text-[var(--color-text-muted)] border border-[var(--color-border)]">Custom</span>
                )}
              </span>
              <span className="truncate font-mono text-[11px] text-[var(--color-text-muted)]">{hostOf(p.baseUrl)}</span>
              <span className="flex items-center gap-1.5 text-xs text-[var(--color-text-muted)]">
                <span className={`h-1.5 w-1.5 rounded-full ${DOT[r.tone]}`} aria-hidden />
                {r.text}
              </span>
              {selected && (
                <span className="absolute right-2.5 top-2.5 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--color-primary)] text-[var(--color-bg)]" aria-label="Default">
                  <Check size={11} strokeWidth={3} />
                </span>
              )}
            </button>
            {!p.isBuiltIn && (
              <Tooltip content={`Remove ${p.label}`}>
                <button
                  type="button"
                  aria-label={`Remove ${p.label}`}
                  onClick={() => onRemove(p)}
                  className={`absolute bottom-2 right-2 flex h-6 w-6 items-center justify-center rounded-md cursor-pointer text-[var(--color-text-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-danger)]/10 transition-colors`}
                >
                  <X size={13} />
                </button>
              </Tooltip>
            )}
          </div>
        );
      })}
      <button
        type="button"
        onClick={onAdd}
        className="flex min-h-[78px] items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--color-border)] text-[13px] font-medium cursor-pointer text-[var(--color-text-muted)] hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] transition-colors"
      >
        <Plus size={14} /> Add custom provider
      </button>
    </div>
  );
}
