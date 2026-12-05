import React from "react";
import { Download, RotateCw, AlertTriangle } from "lucide-react";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "./Dialog";
import { useUpdater } from "../../hooks/useUpdater";
import { updater } from "../../lib/updater";
import { APP_VERSION } from "../../config/app";
import { inlinePieces, parseReleaseNotes } from "../../lib/releaseNotes";

/** One line of a note: bold and code only, never HTML. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {inlinePieces(text).map((p, i) =>
        p.kind === "bold" ? <strong key={i} className="font-semibold text-[var(--color-text)]">{p.text}</strong>
          : p.kind === "code" ? <code key={i} className="rounded bg-[var(--color-bg-tertiary)] px-1 py-px font-mono text-[11px]">{p.text}</code>
            : <React.Fragment key={i}>{p.text}</React.Fragment>)}
    </>
  );
}

/**
 * Update dialog: current → new version, release notes, a download progress bar,
 * and Install & Restart / Later actions. Driven entirely by the shared updater
 * state (`dialogOpen`), so the topbar pill and Settings → About both open it.
 */
export const UpdateDialog = React.memo(function UpdateDialog() {
  const { dialogOpen, status, version, notes, progress, background, error } = useUpdater();
  if (!dialogOpen) return null;

  const downloading = status === "downloading";
  const staged = status === "staged";
  const ready = status === "ready";
  const pct = Math.round(progress * 100);
  const parsed = parseReleaseNotes(notes);
  const shown = parsed.summary || parsed.items.length ? parsed : null;

  return (
    <Dialog
      size="md"
      title={ready ? "Update ready" : staged ? "Update downloaded" : "Update available"}
      icon={<Download size={16} />}
      onClose={() => { if (!downloading) updater.closeDialog(); }}
      dismissable={!downloading}
    >
      <DialogBody
        message={<>Notiq v{APP_VERSION} → <span className="font-medium text-[var(--color-primary)]">v{version}</span></>}
      >
        {/* Release notes */}
        {shown && (
          <div className="dlg-notes" data-testid="update-notes">
            {shown.summary && <p className="dlg-notes__lead">{shown.summary}</p>}
            {shown.items.length > 0 && (
              <ul className="dlg-notes__list">
                {shown.items.map((item, i) => <li key={i}><Inline text={item} /></li>)}
              </ul>
            )}
          </div>
        )}

        {/* Progress */}
        {downloading && (
          <div className="mt-3" aria-live="polite">
            <div className="h-1.5 rounded-full overflow-hidden bg-[var(--color-bg-tertiary)]" role="progressbar"
                 aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Download progress">
              <div className="h-full bg-[var(--color-primary)] transition-[width] duration-150" style={{ width: `${pct}%` }} />
            </div>
            <p className="m-0 mt-1.5 text-[11px] text-[var(--color-text-muted)]">Downloading… {pct}%</p>
          </div>
        )}

        {/* Downloaded already: say what the restart does */}
        {staged && (
          <p className="m-0 mt-3 text-xs leading-relaxed text-[var(--color-text-muted)]" data-testid="update-restart-note">
            The update is downloaded and checked. It installs when you restart Notiq. Open terminals, file transfers and tunnels close then, so save what you are editing first.
          </p>
        )}

        {/* Error */}
        {status === "error" && error && (
          <div role="alert" className="dlg-callout dlg-callout--danger mt-3">
            <AlertTriangle size={14} className="shrink-0 mt-px" aria-hidden />
            <span>{error}</span>
          </div>
        )}
      </DialogBody>

      <DialogFooter divided={!!shown}>
        {ready ? (
          <DialogButton variant="primary" icon={<RotateCw size={13} />} onClick={() => void updater.relaunchApp()}>
            Restart now
          </DialogButton>
        ) : downloading ? (
          <DialogButton variant="primary" loading>{background ? "Downloading…" : "Installing…"}</DialogButton>
        ) : (
          <>
            <DialogButton cancel onClick={() => updater.closeDialog()}>Later</DialogButton>
            <DialogButton variant="primary" icon={staged ? <RotateCw size={13} /> : <Download size={13} />} onClick={() => void updater.install()}>
              {status === "error" ? "Retry" : staged ? "Restart to update" : "Install & Restart"}
            </DialogButton>
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
});
