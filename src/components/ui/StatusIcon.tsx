import { CircleCheck, CircleDashed, CircleMinus, CirclePause, CirclePlus, Clock3, Loader2, TriangleAlert } from "lucide-react";
import { Tooltip } from "./Tooltip";

const states = {
  connected: [CircleCheck, "success"],
  offline: [CircleMinus, "text-muted"],
  new: [CirclePlus, "primary"],
  pending: [Clock3, "warning"],
  connecting: [Loader2, "primary"],
  paused: [CirclePause, "warning"],
  attention: [TriangleAlert, "warning"],
  unconfigured: [CircleDashed, "text-muted"],
} as const;

type Status = keyof typeof states;

/** Omit label beside visible status text. Standalone icons expose the label on hover and focus. */
export function StatusIcon({ state, label, inherit = false }: { state: Status; label?: string; inherit?: boolean }) {
  const [Glyph, tone] = states[state];
  const glyph = <Glyph aria-hidden size={label ? 16 : 14} className={state === "connecting" ? "shrink-0 motion-safe:animate-spin" : "shrink-0"}
                       color={inherit ? "currentColor" : `var(--color-${tone})`} />;
  return label ? (
    <Tooltip content={label}>
      <span role="img" aria-label={label} tabIndex={0} className="inline-flex size-6 items-center justify-center rounded-md">
        {glyph}
      </span>
    </Tooltip>
  ) : glyph;
}
