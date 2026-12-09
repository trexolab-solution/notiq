import React from "react";
import { Download, RotateCw } from "lucide-react";
import { useUpdater } from "../../hooks/useUpdater";
import { updater } from "../../lib/updater";
import { Tooltip } from "../ui/Tooltip";
import { Spinner } from "../ui/Loading";

const RING = 16;
const R = 6.5;
const CIRC = 2 * Math.PI * R;

/** A small progress ring: a track, and an arc that fills as the download goes (it turns while the size is unknown). */
function ProgressRing({ progress }: { progress: number }) {
  const known = progress > 0;
  return (
    <svg className={`update-ring${known ? "" : " update-ring--wait"}`} width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`} aria-hidden>
      <circle className="update-ring__track" cx={RING / 2} cy={RING / 2} r={R} />
      <circle className="update-ring__arc" cx={RING / 2} cy={RING / 2} r={R}
              strokeDasharray={CIRC} strokeDashoffset={CIRC * (1 - (known ? Math.min(1, progress) : 0.25))} />
    </svg>
  );
}

/**
 * The "update" button in the top bar. Hidden unless an update is available, downloading, downloaded or installed.
 * A download runs in the background: the button shows a ring that fills with the percentage, and a click opens the
 * dialog (with the notes and the same progress). Once downloaded it says "Restart to update".
 */
export const UpdateButton = React.memo(function UpdateButton() {
  const { status, version, progress } = useUpdater();

  if (status !== "available" && status !== "downloading" && status !== "staged" && status !== "installing" && status !== "ready") return null;

  const pct = Math.round(progress * 100);
  const label =
    status === "downloading" ? (pct > 0 ? `Downloading ${pct}%` : "Downloading…") :
    status === "installing"  ? "Installing…" :
    status === "staged" || status === "ready" ? "Restart to update" :
    /* available */            "Update";
  const tip =
    status === "downloading" ? `Downloading v${version ?? ""} in the background${pct > 0 ? `, ${pct}%` : ""}. Keep working; click to see the details.` :
    status === "installing"  ? "Installing the update…" :
    status === "staged"      ? `Update${version ? ` v${version}` : ""} is downloaded. Restart Notiq to install it.` :
    status === "ready"       ? "Update installed. Click to restart." :
    /* available */            `Update available${version ? `: v${version}` : ""}`;

  const onClick = () => {
    if (status === "ready") void updater.relaunchApp();
    else if (status !== "installing") updater.openDialog();
  };

  return (
    <Tooltip content={tip}>
      <button
        className={`update-pill${status === "available" || status === "staged" ? " update-pill--attention" : ""}`}
        aria-label={status === "downloading" ? `${label}. Open the update details.` : tip}
        aria-busy={status === "downloading" || status === "installing" || undefined}
        onClick={onClick}
        disabled={status === "installing"}
      >
        {status === "downloading"
          ? <ProgressRing progress={progress} />
          : status === "installing"
            ? <Spinner size={12} />
            : status === "ready" || status === "staged"
              ? <RotateCw size={12} />
              : <Download size={12} />}
        <span>{label}</span>
      </button>
    </Tooltip>
  );
});
