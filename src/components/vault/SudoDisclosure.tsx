import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

/** A part that opens and closes: one bordered row with a turning arrow, its content inside the same border. */
export function SudoDisclosure({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group/more overflow-hidden rounded-md border border-[var(--color-border)] text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 font-medium text-[var(--color-text)] hover:bg-[var(--color-bg-tertiary)] [&::-webkit-details-marker]:hidden">
        <ChevronRight size={14} aria-hidden className="shrink-0 text-[var(--color-text-muted)] transition-transform group-open/more:rotate-90 motion-reduce:transition-none" />
        {title}
      </summary>
      <div className="border-t border-[var(--color-border)] px-3 py-2.5">{children}</div>
    </details>
  );
}
