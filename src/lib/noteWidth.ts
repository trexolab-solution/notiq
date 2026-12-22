/** How wide a note's text column is in Live and Preview, when the user has dragged it. Unset: each keeps its own. */
const KEY = "pref:noteWidth";
export const MIN_NOTE_WIDTH = 420;

function show(width: number | null) {
  const root = document.documentElement.style;
  if (width === null) root.removeProperty("--note-width");
  else root.setProperty("--note-width", `${width}px`);
}

export function setNoteWidth(width: number | null): void {
  const next = width === null ? null : Math.max(MIN_NOTE_WIDTH, Math.round(width));
  if (next === null) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, String(next));
  show(next);
}

export function restoreNoteWidth(): void {
  const saved = Number(localStorage.getItem(KEY));
  show(saved >= MIN_NOTE_WIDTH ? saved : null);
}
