/**
 * F5, Ctrl+R and Ctrl+Shift+R reload the web view of a window. In Notiq that would drop the SSH terminal, the
 * file manager's connection and every open tab's unsaved state, so these keys never reload. A place that has
 * something to refresh (the file manager) handles F5 itself.
 */
export function isReloadKey(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): boolean {
  if (e.altKey) return false;
  if (e.key === "F5") return true;
  return (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r";
}

/** Stops the web view's own reload keys in this window. Call once at start-up; it returns the undo. */
export function installReloadBlock(target: Window = window): () => void {
  const onKey = (e: KeyboardEvent) => { if (isReloadKey(e)) e.preventDefault(); };
  target.addEventListener("keydown", onKey, true);
  return () => target.removeEventListener("keydown", onKey, true);
}
