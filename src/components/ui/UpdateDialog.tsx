import React from "react";
import { Download, RotateCw, AlertTriangle } from "lucide-react";
import { Dialog, DialogBody, DialogButton, DialogFooter } from "./Dialog";
import { ReleaseNotesView } from "./ReleaseNotesView";
import { useUpdater } from "../../hooks/useUpdater";
import { updater } from "../../lib/updater";
import { APP_VERSION } from "../../config/app";

/**
 * Update dialog: current → new version and the release notes as a markdown preview. Nothing here blocks the app: the
 * download runs in the background (the top button shows a ring with the percentage), so this can be closed at any
 * time. A downloaded update installs only on "Restart to update". Driven by the shared updater state (`dialogOpen`),
 * so the top button, the update card and Settings → About all open it.
 */
export const UpdateDialog = React.memo(function UpdateDialog() {
  const { dialogOpen, status, version, notes, progress, bytesReceived, bytesTotal, error } = useUpdater();
  if (!dialogOpen) return null;

  const downloading = status === "downloading";
  const installing = status === "installing";
  const staged = status === "staged";
  const ready = status === "ready";
  const mb = (bytes:number) => (bytes/1048576).toFixed(1) + " MB";
  const unknown = !bytesTotal && !!bytesReceived && !progress;
  const pct = Math.round(progress * 100);

  return (
    <Dialog
      size="md"
      title={ready ? "Update installed" : installing ? "Installing update" : staged ? "Ready to install" : downloading ? "Downloading update" : "Update available"}
      icon={<Download size={16} />}
      onClose={() => { if (!installing) updater.closeDialog(); }}
      dismissable={!installing}
    >
      <DialogBody
        message={<>Notiq v{APP_VERSION} → <span className="font-medium text-[var(--color-primary)]">v{version}</span></>}
      >
        <ReleaseNotesView notes={notes} />

        {/* Progress: in the background, so this is only a view of it */}
        {downloading && (
          <div className="mt-3" aria-live="polite">
            <div className="h-1.5 rounded-full overflow-hidden bg-[var(--color-bg-tertiary)]" role="progressbar"
                 aria-valuemin={0} aria-valuemax={100} aria-valuenow={unknown ? undefined : pct} aria-label="Download progress">
              <div className="h-full bg-[var(--color-primary)] transition-[width] duration-150" style={{ width: unknown ? "35%" : `${pct}%` }} />
            </div>
            <p className="m-0 mt-1.5 text-[11px] text-[var(--color-text-muted)]" data-testid="update-background-note">
              Downloading… {!unknown && `${pct}%`}{!!bytesReceived && ` ${mb(bytesReceived)}${bytesTotal ? " of "+mb(bytesTotal) : ""}`}. It continues in the background; keep working. The top bar shows the progress.
            </p>
          </div>
        )}

        {/* Downloaded already: say what the restart does */}
        {staged && !error && (
          <p className="m-0 mt-3 text-xs leading-relaxed text-[var(--color-text-muted)]" data-testid="update-restart-note">
            The update is downloaded and checked. It installs when you restart Notiq. Open terminals, file transfers and tunnels close then, so save what you are editing first.
          </p>
        )}

        {/* Error */}
        {error && (status === "available" || status === "staged" || status === "error") && (
          <div role="alert" className="dlg-callout dlg-callout--danger mt-3">
            <AlertTriangle size={14} className="shrink-0 mt-px" aria-hidden />
            <span>{error}<small className="block mt-1">{status==="error" ? "Check your connection, then retry the update check." : staged ? "Save your work and retry installation." : "The download did not complete. Retry to fetch the update again."}</small></span>
          </div>
        )}
      </DialogBody>

      <DialogFooter divided>
        {ready ? (
          <DialogButton variant="primary" icon={<RotateCw size={13} />} onClick={() => void updater.relaunchApp()}>
            Restart now
          </DialogButton>
        ) : installing ? (
          <DialogButton variant="primary" loading>Installing…</DialogButton>
        ) : downloading ? (
          <DialogButton cancel onClick={() => updater.closeDialog()}>Close</DialogButton>
        ) : (
          <>
            <DialogButton cancel onClick={() => updater.closeDialog()}>Later</DialogButton>
            {staged ? (
              <DialogButton variant="primary" icon={<RotateCw size={13} />} onClick={() => void updater.install()}>
                {error ? "Try again" : "Restart to update"}
              </DialogButton>
            ) : (
              <DialogButton variant="primary" icon={<Download size={13} />} onClick={() => { if(status==="error"){void updater.check({silent:false});return;} void updater.download({ byUser: true }); updater.closeDialog(); }}>
                {error ? "Try again" : "Download update"}
              </DialogButton>
            )}
          </>
        )}
      </DialogFooter>
    </Dialog>
  );
});
