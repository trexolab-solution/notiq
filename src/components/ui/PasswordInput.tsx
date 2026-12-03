import React, { useState } from "react";
import { Eye, EyeOff, ArrowBigUp } from "lucide-react";
import { Input } from "./Input";

import { Tooltip } from "./Tooltip";
type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> & {
  /** One more icon button inside the field, at its right end (the eye moves left of it). */
  action?: { label: string; icon: React.ReactNode; onClick: () => void };
};

const ICON_BUTTON = "p-1 rounded cursor-pointer text-[var(--color-text-muted)] hover:text-[var(--color-text)]";

/**
 * Password field with a show/hide (eye) toggle and a Caps Lock indicator. The indicator is an icon inside the
 * field (room for it is always reserved), so the layout around the field never moves when Caps Lock changes.
 * Visibility resets on unmount.
 */
export const PasswordInput = React.memo(function PasswordInput({ style, onKeyDown, onKeyUp, onBlur, action, ...props }: Props) {
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const readCaps = (e: React.KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.("CapsLock") ?? false);
  return (
    <div className="relative w-full">
      <Input {...props} type={show ? "text" : "password"} style={{ paddingRight: action ? 76 : 54, ...style }}
             onKeyDown={(e) => { readCaps(e); onKeyDown?.(e); }}
             onKeyUp={(e) => { readCaps(e); onKeyUp?.(e); }}
             onBlur={(e) => { setCaps(false); onBlur?.(e); }} />
      <button
        type="button"
        tabIndex={-1}
        aria-label={show ? "Hide password" : "Show password"}
        aria-pressed={show}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setShow((s) => !s)}
        className={`absolute top-1/2 -translate-y-1/2 ${action ? "right-8" : "right-1.5"} ${ICON_BUTTON}`}
      >
        {show ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>
      {action && (
        <Tooltip content={action.label}>
          <button type="button" aria-label={action.label} disabled={props.disabled} onMouseDown={(e) => e.preventDefault()} onClick={action.onClick}
                  className={`absolute right-1.5 top-1/2 -translate-y-1/2 ${ICON_BUTTON} disabled:opacity-40 disabled:cursor-not-allowed`}>
            {action.icon}
          </button>
        </Tooltip>
      )}
      {caps && (
        <Tooltip content="Caps Lock is on"><span className={`absolute ${action ? "right-[3.75rem]" : "right-7"} top-1/2 -translate-y-1/2 inline-flex text-[var(--color-warning)]`}>
          <ArrowBigUp size={15} aria-hidden />
        </span></Tooltip>
      )}
      <span role="status" className="sr-only">{caps ? "Caps Lock is on" : ""}</span>
    </div>
  );
});
