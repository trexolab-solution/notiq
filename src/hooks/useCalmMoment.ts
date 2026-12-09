import { useEffect, useState } from "react";

/** The window is showing, in front, and no dialog is open over the app. */
function isCalm(): boolean {
  if (typeof document === "undefined") return false;
  return document.visibilityState === "visible" && document.hasFocus() && !document.querySelector('[aria-modal="true"]');
}

/**
 * True at a good moment to tell the person something that can wait: they are looking at the app (not a hidden
 * tray window or another program) and nothing modal is open. Follows focus, visibility and dialogs as they change.
 */
export function useCalmMoment(): boolean {
  const [calm, setCalm] = useState(isCalm);
  useEffect(() => {
    const update = () => setCalm(isCalm());
    update();
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    const watch = new MutationObserver(update);
    watch.observe(document.body, { childList: true, subtree: true });
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
      watch.disconnect();
    };
  }, []);
  return calm;
}
