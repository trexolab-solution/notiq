import { useEffect, useRef, useState } from "react";
import { ArrowRight, X } from "lucide-react";
import { Button } from "./Button";
import { useUpdater } from "../../hooks/useUpdater";
import { useCalmMoment } from "../../hooks/useCalmMoment";
import { updater } from "../../lib/updater";
import { loadSnooze, noticeDue, NOTICE_MIN_UPTIME_MS, saveSnooze, UPDATE_LATER_MS, type Snooze } from "../../lib/updateSchedule";
import { APP_VERSION } from "../../config/app";
import logoUrl from "../../assets/logo.png";

export { UPDATE_LATER_MS };

/**
 * "A new version is available", as a card over the app: the small button in the title bar was easy to miss. It takes
 * no focus and blocks nothing, and it waits for a good moment (see `noticeDue`): the app has been open a little while,
 * the window is in front, and no dialog is open. It does not show while the update downloads (the button's ring says
 * that). "Later" (or ×) puts it away for a day for that version, even across restarts; a newer version asks at once.
 * The button stays the whole time.
 *
 * It sits below every dialog (they start at z-50): above one, a click on it would open the update dialog behind
 * that dialog, with the focus on a button nobody can see.
 */
export function UpdateNotice() {
  const { status, version, dialogOpen } = useUpdater();
  const calm = useCalmMoment();
  const [snooze, setSnooze] = useState<Snooze | null>(loadSnooze);
  const [now, setNow] = useState(() => Date.now());
  const openedAt = useRef(Date.now());

  // Re-check the moment the launch grace or the snooze runs out (nothing else would re-render).
  useEffect(() => {
    const waits = [NOTICE_MIN_UPTIME_MS - (Date.now() - openedAt.current), snooze ? snooze.until - Date.now() : -1].filter((w) => w > 0);
    if (!waits.length) return;
    const t = setTimeout(() => setNow(Date.now()), Math.min(...waits) + 50);
    return () => clearTimeout(t);
  }, [snooze, now]);

  if (!noticeDue({ status, version, dialogOpen, snooze, now: Date.now(), uptimeMs: Date.now() - openedAt.current, calm }) || !version) return null;
  const later = () => { const next = { version, until: Date.now() + UPDATE_LATER_MS }; saveSnooze(next); setNow(Date.now()); setSnooze(next); };
  const staged = status === "staged";

  return (
    <section aria-labelledby="update-notice-title" data-update-notice=""
             className="fixed right-4 top-12 z-[45] w-[20rem] max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-4 text-[var(--color-text)] shadow-[0_8px_30px_rgb(0_0_0/0.18),0_1px_3px_rgb(0_0_0/0.1)]">
      <div className="flex items-center gap-3">
        <img src={logoUrl} alt="" className="h-9 w-9 shrink-0 select-none" draggable={false} />
        <div className="min-w-0 flex-1">
          {/* Announced once when it appears. */}
          <h2 id="update-notice-title" role="status" className="text-[13px] font-semibold leading-tight">{staged ? "Restart to update" : "Update available"}</h2>
          <p className="mt-1 flex items-center gap-1.5 text-xs leading-tight text-[var(--color-text-muted)] tabular-nums">
            <span className="sr-only">You have Notiq </span>{APP_VERSION}
            <ArrowRight size={11} aria-hidden />
            <span className="sr-only">, new version </span>
            <span className="font-semibold text-[var(--color-primary)]">{version}</span>
          </p>
          {staged && <p className="mt-1 text-xs leading-snug text-[var(--color-text-muted)]">Downloaded and ready. Restart Notiq to use it.</p>}
        </div>
        <button type="button" aria-label="Close the update notice" onClick={later}
                className="-mr-1.5 -mt-1.5 shrink-0 cursor-pointer self-start rounded-md p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-tertiary)] hover:text-[var(--color-text)]">
          <X size={14} aria-hidden />
        </button>
      </div>
      <div className="mt-4 flex items-center gap-2">
        <button type="button" onClick={() => updater.openDialog()}
                className="mr-auto cursor-pointer rounded px-1 text-xs font-medium text-[var(--color-primary)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-primary)]">
          What's new
        </button>
        <Button size="sm" className="h-8 px-3" onClick={later}>Later</Button>
        {staged
          ? <Button size="sm" variant="primary" className="h-8 px-3.5" onClick={() => updater.openDialog()}>Restart to update</Button>
          : <Button size="sm" variant="primary" className="h-8 px-3.5" onClick={() => void updater.download({ byUser: true })}>Download</Button>}
      </div>
    </section>
  );
}
