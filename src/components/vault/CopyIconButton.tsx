import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";
import { copySecret } from "../../lib/secureCopy";

const FEEDBACK_MS = 1500;

interface Props {
  /** What gets copied; the button is disabled while it's empty. */
  value: string;
  /** Names the field in the tooltip / accessible label, e.g. "password". */
  label: string;
  /** Extra button classes, e.g. the list editors' row-action size. */
  className?: string;
  /** Shown instead of the copy icon, where it has to be told apart from another copy button. */
  icon?: React.ReactNode;
}

/**
 * Icon-only copy button for vault secrets: tooltip on hover, and the icon turns
 * into a check mark for a moment once the value is on the clipboard (the clipboard
 * is still wiped after the "Clear copied secrets after" setting by `copySecret`).
 */
export function CopyIconButton({ value, label, className = "!p-0 h-7 w-7 justify-center shrink-0", icon }: Props) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const onClick = useCallback(async () => {
    if (!(await copySecret(value, label, { quiet: true }))) return;
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), FEEDBACK_MS);
  }, [value, label]);

  return (
    <Tooltip content={copied ? "Copied" : `Copy ${label}`}>
      <Button
        size="sm"
        aria-label={copied ? `${label} copied` : `Copy ${label}`}
        icon={copied ? <Check size={13} style={{ color: "var(--color-success)" }} /> : icon ?? <Copy size={13} />}
        disabled={!value}
        className={className}
        onClick={() => { void onClick(); }}
      />
    </Tooltip>
  );
}
