import { writeText } from "@tauri-apps/plugin-clipboard-manager";

const svg = (path: string) => `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const STATES = {
  idle: { label: "Copy code", icon: svg('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>') },
  done: { label: "Copied", icon: svg('<path d="M20 6 9 17l-5-5"/>') },
  failed: { label: "Copy failed", icon: svg('<path d="M18 6 6 18M6 6l12 12"/>') },
};

/** An icon button that copies `text` and shows for a moment whether that worked. */
export function copyButton(text: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "cm-live-copy";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const show = (state: keyof typeof STATES) => {
    b.dataset.state = state;
    b.innerHTML = STATES[state].icon;
    b.title = STATES[state].label;
    b.setAttribute("aria-label", STATES[state].label);
    clearTimeout(timer);
    if (state !== "idle") timer = setTimeout(() => show("idle"), 1800);
  };
  show("idle");
  b.addEventListener("mousedown", (e) => e.preventDefault());
  b.addEventListener("click", () => { void writeText(text).then(() => show("done"), () => show("failed")); });
  return b;
}
