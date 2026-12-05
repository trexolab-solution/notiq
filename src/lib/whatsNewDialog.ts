// Whether the "What's New" window is open. A small shared state (like lib/updater.ts) so the startup check, Settings
// and the window itself don't depend on which of them mounted first.

type Listener = (open: boolean) => void;

let isOpen = false;
const listeners = new Set<Listener>();

function set(next: boolean) {
  if (next === isOpen) return;
  isOpen = next;
  listeners.forEach((l) => l(isOpen));
}

export const whatsNewDialog = {
  isOpen: () => isOpen,
  open: () => set(true),
  close: () => set(false),
  subscribe(l: Listener): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
  },
};
