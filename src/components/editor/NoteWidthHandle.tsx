import { useEffect, useRef } from "react";
import { GripVertical } from "lucide-react";
import { restoreNoteWidth, setNoteWidth } from "../../lib/noteWidth";

/**
 * The grip on the right edge of a note's text column. The column is centred in the parent, so dragging it moves both
 * edges alike. CSS places it (see `.note-width-handle`); `fallback` is this view's width while none has been chosen.
 */
export function NoteWidthHandle({ fallback }: { fallback: string }) {
  const dragging = useRef(false);
  useEffect(restoreNoteWidth, []);

  const stop = () => {
    if (!dragging.current) return;
    dragging.current = false;
    window.dispatchEvent(new Event("resize"));   // the editor measures its lines again
  };

  return (
    <div
      className="note-width-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="Text width"
      title="Drag to change the width, double-click to reset"
      style={{ ["--note-width-fallback" as string]: fallback }}
      onPointerDown={(e) => {
        e.preventDefault();
        dragging.current = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const pane = e.currentTarget.parentElement;
        if (!dragging.current || !pane) return;
        const { left, width } = pane.getBoundingClientRect();
        setNoteWidth(Math.min(width, 2 * (e.clientX - left - width / 2)));
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onDoubleClick={() => { setNoteWidth(null); window.dispatchEvent(new Event("resize")); }}
    >
      <span aria-hidden><GripVertical size={12} /></span>
    </div>
  );
}
