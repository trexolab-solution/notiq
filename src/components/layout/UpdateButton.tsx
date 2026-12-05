import React from "react";
import { Download, RotateCw } from "lucide-react";
import { useUpdater } from "../../hooks/useUpdater";
import { updater } from "../../lib/updater";
import { Tooltip } from "../ui/Tooltip";
import { Spinner } from "../ui/Loading";

/**
 * Zed-style "update available" pill in the topbar. Hidden unless an update is
 * available / downloading / installed-and-ready. Clicking opens the update
 * dialog (or restarts once the update is installed).
 */
export const UpdateButton = React.memo(function UpdateButton() {
  const { status, version, progress, background } = useUpdater();

  if (status !== "available" && status !== "downloading" && status !== "staged" && status !== "ready") return null;

  const pct = Math.round(progress * 100);
  const label =
    status === "downloading" ? `${background ? "Downloading" : "Updating"}… ${pct}%` :
    status === "staged" || status === "ready" ? "Restart to update" :
    /* available */            "Update";
  const tip =
    status === "downloading" ? (background ? "Downloading the update in the background…" : "Downloading update…") :
    status === "staged"      ? `Update${version ? ` v${version}` : ""} is downloaded — restart Notiq to install it` :
    status === "ready"       ? "Update installed — click to restart" :
    /* available */            `Update available${version ? ` — v${version}` : ""}`;

  const onClick = () => {
    // A downloaded update opens the dialog first: it names what is new and what a restart closes.
    if (status === "available" || status === "staged") updater.openDialog();
    else if (status === "ready") void updater.relaunchApp();
  };

  return (
    <Tooltip content={tip}>
      <button
        className={`update-pill${status === "available" || status === "staged" ? " update-pill--attention" : ""}`}
        aria-label={status === "downloading" ? label : tip}
        aria-busy={status === "downloading" || undefined}
        onClick={onClick}
        disabled={status === "downloading"}
      >
        {/* The pill has room: spinner + "Updating… 42%" (ui/Loading.tsx rule 4). */}
        {status === "downloading"
          ? <Spinner size={12} />
          : status === "ready" || status === "staged"
            ? <RotateCw size={12} />
            : <Download size={12} />}
        <span>{label}</span>
      </button>
    </Tooltip>
  );
});
