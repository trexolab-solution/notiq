import { useEffect, useState } from "react";
import { GRID_ITEM_PX, type GridSize } from "../../lib/filesPrefs";

const BONE = "rounded bg-[var(--color-bg-tertiary)] motion-safe:animate-pulse";
/** Name widths that repeat down the list, so the placeholder reads like real file names rather than a stripe. */
const WIDTHS = [62, 44, 71, 38, 55, 66, 47, 59, 35, 68, 51, 42];

/**
 * True once `on` has stayed true for `ms`: a placeholder that would only flash for a fast load never shows.
 * Turns false at once when `on` does.
 */
export function useDelayed(on: boolean, ms = 140): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) { setShown(false); return; }
    const t = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return on && shown;
}

/** The shape of a folder listing while it loads: rows like the list view, or tiles like the grid. */
export function RemoteListSkeleton({ view, size = "medium", rows = 12 }: { view: "list" | "grid"; size?: GridSize; rows?: number }) {
  if (view === "grid") {
    const icon = { xsmall: 24, small: 30, medium: 42, large: 60, xlarge: 88 }[size];
    return (
      <div className="rf-tiles flex-1 min-h-0 overflow-hidden py-3" role="status" aria-label="Loading files" data-remote-skeleton="">
        <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${GRID_ITEM_PX[size]}px, 1fr))` }}>
          {Array.from({ length: rows * 2 }, (_, i) => (
            <div key={i} className="flex flex-col items-center gap-2 px-1.5 py-2" aria-hidden>
              <div className={BONE} style={{ width: icon, height: icon, animationDelay: `${(i % 6) * 70}ms` }} />
              <div className={`${BONE} h-2.5`} style={{ width: `${WIDTHS[i % WIDTHS.length]}%`, animationDelay: `${(i % 6) * 70}ms` }} />
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="flex-1 min-h-0 overflow-hidden" role="status" aria-label="Loading files" data-remote-skeleton="">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="rf-cols grid grid-cols-[minmax(0,1fr)_88px_150px_88px] items-center h-8" aria-hidden
             style={{ opacity: 1 - i * (0.6 / rows) }}>
          <div className="flex items-center gap-2 px-2 min-w-0">
            <div className={`${BONE} size-[15px] shrink-0`} style={{ animationDelay: `${i * 60}ms` }} />
            <div className={`${BONE} h-2.5`} style={{ width: `${WIDTHS[i % WIDTHS.length]}%`, animationDelay: `${i * 60}ms` }} />
          </div>
          <div className="px-2 flex justify-end"><div className={`${BONE} h-2.5 w-10`} style={{ animationDelay: `${i * 60}ms` }} /></div>
          <div className="px-2"><div className={`${BONE} h-2.5 w-24`} style={{ animationDelay: `${i * 60}ms` }} /></div>
          <div className="px-2 flex justify-end"><div className={`${BONE} h-2.5 w-16`} style={{ animationDelay: `${i * 60}ms` }} /></div>
        </div>
      ))}
    </div>
  );
}
