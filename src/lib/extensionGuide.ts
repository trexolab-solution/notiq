// Whether the "Set up the browser extension" guide is open. A small shared state like lib/guideDialog.ts, so the
// nudge card, Settings and the command palette can open it without knowing where it is mounted.

type Listener = () => void;
let isOpen = false;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

export const extensionGuide = {
  isOpen: () => isOpen,
  open() { if (!isOpen) { isOpen = true; emit(); } },
  close() { if (isOpen) { isOpen = false; emit(); } },
  subscribe(l: Listener): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
};
