/**
 * Work that is still writing to a tab's vault item (a save, files being attached). Whatever is about to remove the
 * item waits for it first, so a write can't fail halfway or bring a removed item back. Counts only; holds no data.
 */
const running = new Map<string, Set<Promise<unknown>>>();

/** Notes that `work` is writing for the tab, and hands it back. */
export function trackTabWork<T>(tabId: string, work: Promise<T>): Promise<T> {
  const set = running.get(tabId) ?? new Set<Promise<unknown>>();
  running.set(tabId, set);
  set.add(work);
  const done = () => {
    set.delete(work);
    if (!set.size && running.get(tabId) === set) running.delete(tabId);
  };
  void work.then(done, done);
  return work;
}

/** Resolves once nothing is writing for the tab, work started while waiting included. */
export async function whenTabIdle(tabId: string): Promise<void> {
  for (let set = running.get(tabId); set?.size; set = running.get(tabId)) await Promise.allSettled([...set]);
}
