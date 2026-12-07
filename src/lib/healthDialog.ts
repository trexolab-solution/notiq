// Whether Vault health is open from outside the vault sidebar (the expiry reminder, the command palette). A small
// shared state like lib/extensionGuide.ts; the sidebar's own "Vault health…" keeps its own copy of the dialog.

type Listener = () => void;
let isOpen = false;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

export const healthDialog = {
  isOpen: () => isOpen,
  open() { if (!isOpen) { isOpen = true; emit(); } },
  close() { if (isOpen) { isOpen = false; emit(); } },
  subscribe(l: Listener): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
};
