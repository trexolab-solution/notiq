import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Lock, LockOpen } from "lucide-react";
import { Button } from "../ui/Button";

interface Props {
  /** The vault is locked: blur what is behind and take all input away from it. */
  locked: boolean;
  /** What keeps going behind the curtain ("Your session is still running."). */
  note: string;
  onUnlock: () => void;
  children: ReactNode;
}

/**
 * The curtain over a live server session (SSH terminal, file manager) while the vault is locked. What is behind
 * stays mounted, so the connection, a running command and a running transfer carry on; it is blurred past reading
 * and made `inert`, so it takes no click, key, paste, selection or focus until the vault is unlocked.
 *
 * Dialogs and menus are drawn outside this element, so whoever uses it must not show its own while `locked`.
 */
export function LockCurtain({ locked, note, onUnlock, children }: Props) {
  const content = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  /** What had the keyboard when the curtain came down, to give it back. */
  const focused = useRef<HTMLElement | null>(null);

  // A layout effect, so the content is never on screen, unlocked-looking or typable, for a frame.
  useLayoutEffect(() => {
    const el = content.current;
    if (!el) return;
    el.toggleAttribute("inert", locked);
    if (locked) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && el.contains(active)) {
        focused.current = active;
        active.blur();
        // Blurring a frame (the PDF viewer) doesn't take the keyboard out of its page; focusing outside it does.
        overlay.current?.querySelector("button")?.focus({ preventScroll: true });
      }
    } else if (focused.current) {
      const back = focused.current;
      focused.current = null;
      if (back.isConnected && (document.activeElement === document.body || !document.activeElement)) back.focus({ preventScroll: true });
    }
  }, [locked]);

  return (
    <div className="lock-curtain-host">
      <div ref={content} className={`lock-curtain-content${locked ? " is-locked" : ""}`} aria-hidden={locked || undefined}>
        {children}
      </div>
      {locked && (
        <div ref={overlay} className="lock-curtain" role="group" aria-label="Vault locked" data-testid="lock-curtain"
             onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
          <div className="lock-curtain-body">
            <span className="lock-curtain-icon" aria-hidden><Lock size={20} strokeWidth={1.8} /></span>
            <p className="lock-curtain-title">Vault locked</p>
            <p className="lock-curtain-note" role="status">{note}</p>
            <Button variant="primary" size="sm" icon={<LockOpen size={13} />} onClick={onUnlock} className="lock-curtain-unlock">
              Unlock
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
