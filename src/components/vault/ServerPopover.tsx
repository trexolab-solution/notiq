import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Button } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";
import { useClickOutside } from "../../hooks/useClickOutside";
import { useEscapeKey } from "../../hooks/useEscapeKey";

const MARGIN = 8;

/**
 * An icon button that opens a small popover under it: a titled card in the app's own look, closed by Escape, a click
 * outside or its × button. Shared by "Server details" and "Disks" so the two look and behave the same.
 * `style` tints the button (for a status colour). `width` is the popover's width in px (kept inside the window).
 */
export function ServerPopover({ label, hint, icon, titleIcon, width = 320, buttonStyle, tone, children }: {
  /** The button's tooltip, the popover's title and its accessible name. */
  label: string;
  /** A line under the tooltip's title. */
  hint?: string;
  icon: ReactNode;
  titleIcon?: ReactNode;
  width?: number;
  buttonStyle?: CSSProperties;
  tone?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const trigger = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);

  // Under the button and inside the window: below it, else above it, else pinned to the top (it then scrolls inside
  // itself). Follows the button when the form scrolls or the window is resized.
  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    const place = () => {
      if (!trigger.current) return;
      const t = trigger.current.getBoundingClientRect();
      const w = Math.min(width, window.innerWidth - 2 * MARGIN);
      const left = Math.max(MARGIN, Math.min(t.right - w, window.innerWidth - w - MARGIN));
      const h = Math.min(popup.current?.scrollHeight ?? 260, window.innerHeight - 2 * MARGIN);
      const below = t.bottom + 6;
      const above = t.top - h - 6;
      setPos({ left, top: below + h <= window.innerHeight - MARGIN ? below : above >= MARGIN ? above : MARGIN });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [open, width]);

  // For keyboard and screen-reader users: the popover takes the focus once it is in place.
  const placed = pos !== null;
  useEffect(() => { if (placed) popup.current?.focus({ preventScroll: true }); }, [placed]);

  useClickOutside([trigger, popup], () => setOpen(false), open);
  useEscapeKey(() => { setOpen(false); trigger.current?.querySelector("button")?.focus(); }, open);

  return (
    <div ref={trigger} className="shrink-0">
      <Tooltip content={label} description={hint}>
        <Button type="button" size="sm" icon={icon} aria-label={label} aria-haspopup="dialog" aria-expanded={open} data-popover-tone={tone}
                className="!p-0 h-7 w-7 justify-center border border-[var(--color-border)]" style={buttonStyle} onClick={() => setOpen((o) => !o)} />
      </Tooltip>
      {/* In the body: inside the scrolling, container-query column a "fixed" popover would be clipped and misplaced. */}
      {open && createPortal(
        <div ref={popup} role="dialog" aria-label={label} tabIndex={-1} data-server-popover={label.toLowerCase().replace(/\W+/g, "-")}
             className="fixed z-50 flex flex-col overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-secondary)] text-[var(--color-text)] shadow-2xl outline-none"
             style={{ width: `min(${width}px, calc(100vw - ${2 * MARGIN}px))`, maxHeight: `calc(100vh - ${2 * MARGIN}px)`, ...(pos ?? { left: 0, top: 0, visibility: "hidden" }) }}>
          <header className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-bg-tertiary)]/40 px-3.5 py-2.5">
            <span aria-hidden className="text-[var(--color-primary)]">{titleIcon ?? icon}</span>
            <h3 className="flex-1 min-w-0 truncate text-[13px] font-semibold">{label}</h3>
            <button type="button" aria-label={`Close ${label}`} onClick={() => { setOpen(false); trigger.current?.querySelector("button")?.focus(); }}
                    className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-tertiary)] hover:text-[var(--color-text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-primary)]">
              <X size={13} aria-hidden />
            </button>
          </header>
          <div className="min-h-0 overflow-y-auto">{children}</div>
        </div>,
        document.body,
      )}
    </div>
  );
}
