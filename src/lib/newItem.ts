/**
 * A new vault item is written the moment its kind is chosen (attaching a file needs a stored item). Until the user
 * saves it themselves it counts as new: closing or cancelling it removes it again, without a question when nothing
 * was filled in, and after "Save / Discard" when something was. An item that was saved once is never removed this
 * way: discarding its edits only brings back what was saved.
 */
import { useAppStore } from "../store";
import { isVaultPath, vaultAttachList, vaultDiscardNew, vaultErrorMessage } from "./vault";
import { hasCodeDraft } from "./codeDrafts";
import { flushVaultPendingOps } from "./vaultPendingOps";
import { toast } from "./toast";
import { whenTabIdle } from "./tabWork";
import type { Tab } from "../types";

export const NEW_ITEM_DIALOG = {
  title: "Save new item?",
  message: "Discard removes it from the vault.",
  confirmLabel: "Save",
  discardLabel: "Discard",
  cancelLabel: "Keep editing",
} as const;

/** True for an item the user hasn't saved yet and whose content is at hand (a locked tab's isn't). */
export const isNewItem = (tab: Pick<Tab, "newItem" | "filePath" | "vaultLocked">): boolean =>
  !!tab.newItem && !tab.vaultLocked && isVaultPath(tab.filePath);

/** What was typed, without what a form writes by itself: empty values, empty lists and the order of keys. */
function typed(value: unknown): unknown {
  if (Array.isArray(value)) {
    const list = value.map(typed).filter((v) => v !== undefined);
    return list.length ? list : undefined;
  }
  if (value && typeof value === "object") {
    const kept = Object.keys(value).sort().flatMap((k) => {
      const v = typed((value as Record<string, unknown>)[k]);
      return v === undefined ? [] : [[k, v] as const];
    });
    return kept.length ? Object.fromEntries(kept) : undefined;
  }
  return value === "" || value === null ? undefined : value;
}

/** True when `content` holds nothing the blank item didn't: also after something was typed and removed again. */
export function isBlankContent(content: string, blank: string): boolean {
  if (content === blank) return true;
  const read = (text: string): string | null => {
    try { return JSON.stringify(typed(JSON.parse(text)) ?? {}); } catch { return null; }
  };
  const now = read(content);
  const before = read(blank);
  return now !== null && before !== null ? now === before : content.trim() === blank.trim();
}

const tabNow = (id: string) => useAppStore.getState().tabs.find((t) => t.id === id);

/**
 * "filled" when anything was added: typed, waiting in a box, or attached. In doubt it is "filled", so it asks.
 * "saved" when it stopped being new while this waited (the user's own Save was running): close it as any item.
 */
export async function newItemState(tabId: string): Promise<"blank" | "filled" | "saved"> {
  await whenTabIdle(tabId);
  const tab = tabNow(tabId);
  if (!tab?.newItem) return "saved";
  if (!tab.filePath) return "filled";
  if (hasCodeDraft(tab.id) || !isBlankContent(tab.content, tab.newItem.blank)) return "filled";
  try {
    return (await vaultAttachList(tab.filePath)).length ? "filled" : "blank";
  } catch {
    return "filled";
  }
}

const removing = new Set<string>();

/**
 * Removes a new item from the vault for good. True when its tab may close: removed, or kept because it no longer is
 * what this tab last stored (a change from another device must not be lost). False: nothing happened.
 */
export async function discardNewItem(tabId: string): Promise<boolean> {
  if (removing.has(tabId)) return false;
  removing.add(tabId);
  try {
    if (tabNow(tabId)?.isPinned) {
      toast.info("Unpin this tab to remove the new item.");
      return false;
    }
    // A save or an attach under way finishes first; held-back attachment removals act while the item still exists.
    await whenTabIdle(tabId);
    await flushVaultPendingOps();
    const tab = tabNow(tabId);
    if (!tab || !isNewItem(tab) || !tab.newItem || !tab.filePath) return false;
    const removed = await vaultDiscardNew(tab.filePath, tab.newItem.stored, tab.newItem.files);
    if (!removed) toast.info("This item changed elsewhere, so it was kept.");
    return true;
  } catch (e) {
    toast.error(`Couldn't remove the new item: ${vaultErrorMessage(e)}`);
    return false;
  } finally {
    removing.delete(tabId);
  }
}
