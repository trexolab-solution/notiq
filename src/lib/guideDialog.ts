// Whether the Guide window is open, and which chapter it opens at. A small shared state like lib/whatsNewDialog.ts,
// so What's New, Settings and the command palette can open it without knowing where it is mounted.

type Listener = () => void;

let isOpen = false;
let chapter: string | null = null;
const listeners = new Set<Listener>();

const emit = () => listeners.forEach((l) => l());

export const guideDialog = {
  isOpen: () => isOpen,
  /** The chapter asked for by `open(id)`; the window reads it once when it opens. */
  chapter: () => chapter,
  open(id?: string) { chapter = id ?? null; if (!isOpen) isOpen = true; emit(); },
  close() { if (!isOpen) return; isOpen = false; chapter = null; emit(); },
  subscribe(l: Listener): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
};
