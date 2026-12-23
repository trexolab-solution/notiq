import { useState } from "react";
import type { SudoRecord } from "../../lib/sudo";

const LOOKS = {
  approved: ["Approved", "text-[var(--color-success,#22c55e)]"],
  denied: ["Denied", "text-[var(--color-danger,#dc2626)]"],
  automatic: ["Automatic", "text-[var(--color-text-muted)]"],
} as const;

/** What was asked and decided, newest first: one line each, the whole of it on opening. */
export function SudoHistory({ records }: { records: SudoRecord[] }) {
  const [all, setAll] = useState(false);
  const exact = "[direction:ltr] [unicode-bidi:bidi-override]";
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-[var(--color-text-muted)]">History ({records.length})</summary>
      <ul className="m-0 mt-1 max-h-64 list-none overflow-auto rounded-md border border-[var(--color-border)] p-0">
        {(all ? records : records.slice(0, 5)).map((r, i) => {
          const [label, colour] = LOOKS[r.decision];
          return (
            <li key={`${r.at}-${i}`} className="border-t border-[var(--color-border)] first:border-t-0">
              <details>
                <summary className="flex cursor-pointer list-none items-center gap-2 px-2 py-1.5">
                  <span className={`w-16 shrink-0 font-medium ${colour}`}>{label}</span>
                  <code className={`min-w-0 flex-1 truncate font-mono ${exact}`}>{r.command}</code>
                  <time className="shrink-0 text-[var(--color-text-muted)]">
                    {new Date(r.at * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                  </time>
                </summary>
                <div className="flex flex-col gap-1 bg-[var(--color-bg-tertiary)] px-2 py-1.5">
                  <pre className={`m-0 whitespace-pre-wrap break-all font-mono ${exact}`}>{r.command}</pre>
                  {r.script && <pre className={`m-0 max-h-40 overflow-auto whitespace-pre-wrap break-all border-t border-[var(--color-border)] pt-1 font-mono ${exact}`}>{r.script}</pre>}
                  <span className="text-[var(--color-text-muted)]">Asked by {r.user} in {r.folder}</span>
                </div>
              </details>
            </li>
          );
        })}
      </ul>
      {records.length > 5 && (
        <button type="button" className="mt-1 cursor-pointer border-0 bg-transparent p-0 text-[var(--color-accent)] underline"
                onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${records.length}`}
        </button>
      )}
    </details>
  );
}
