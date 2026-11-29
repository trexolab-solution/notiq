import { useCallback, useEffect, useState } from "react";
import { useAppStore } from "../store";
import type { Tab } from "../types";
import { closeDecision } from "../lib/closeGuard";
import { discardNewItem, isNewItem, newItemState } from "../lib/newItem";

export interface CloseTabControls {
  /** The tab currently awaiting close-confirmation (null = no dialog). */
  pendingTab: Tab | null;
  /**
   * Request to close a tab.
   * - Note or vault entry with unsaved content → confirmation dialog.
   * - Whiteboard with drawn elements → confirmation dialog.
   * - Otherwise → close immediately.
   */
  requestClose: (id: string) => void;
  /** User chose Save → save the file (or vault entry), then close. */
  handleSaveAndClose: () => Promise<void>;
  /** User chose Discard → close without saving. */
  handleDiscardAndClose: () => void;
  /** User cancelled → dismiss the dialog. */
  handleCancelClose: () => void;
}

/** Returns true when a whiteboard tab has any drawn elements persisted. */
function whiteboardHasContent(tabId: string): boolean {
  try {
    const raw = localStorage.getItem(`smart-note:wb-${tabId}`);
    if (!raw) return false;
    const state = JSON.parse(raw) as { elements?: unknown[] };
    return Array.isArray(state.elements) && state.elements.length > 0;
  } catch {
    return false;
  }
}

/**
 * Encapsulates all "close tab with unsaved-changes guard" logic.
 * The caller is responsible for rendering the `ConfirmDialog` when
 * `pendingTab` is non-null.
 */
export function useCloseTab(): CloseTabControls {
  const tabs          = useAppStore((s) => s.tabs);
  const removeTab     = useAppStore((s) => s.removeTab);
  const saveTabToFile = useAppStore((s) => s.saveTabToFile);

  // Only the id is kept: a copy of the tab would hold its text after a lock, and would go stale.
  const [pendingId, setPendingId] = useState<string | null>(null);
  const pendingTab = tabs.find((t) => t.id === pendingId && !t.vaultLocked) ?? null;
  useEffect(() => { if (pendingId && !pendingTab) setPendingId(null); }, [pendingId, pendingTab]);

  const requestClose = useCallback((id: string) => {
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return;
    const decision = closeDecision(tab, whiteboardHasContent);
    if (decision !== "blocked" && isNewItem(tab)) {
      void (async () => {
        const state = await newItemState(id);
        if (state === "filled") setPendingId(id);
        else if (state === "blank") { if (await discardNewItem(id)) removeTab(id); }
        else {
          // Saved meanwhile: ask only if there are edits since.
          const now = useAppStore.getState().tabs.find((t) => t.id === id);
          if (!now) return;
          if (closeDecision(now, whiteboardHasContent) === "confirm") setPendingId(id);
          else removeTab(id);
        }
      })();
      return;
    }
    if (decision === "confirm") setPendingId(id);
    else if (decision === "close") removeTab(id);
  }, [tabs, removeTab]);

  const handleSaveAndClose = useCallback(async () => {
    if (!pendingTab) return;
    const saved = await saveTabToFile(pendingTab.id);
    // Only close if the save completed (user didn't cancel the file-picker)
    if (saved) { removeTab(pendingTab.id); setPendingId(null); }
  }, [pendingTab, saveTabToFile, removeTab]);

  const handleDiscardAndClose = useCallback(() => {
    if (!pendingTab) return;
    const { id } = pendingTab;
    setPendingId(null);
    // A new item is removed with its tab; a saved one only loses the edits.
    if (isNewItem(pendingTab)) void discardNewItem(id).then((close) => { if (close) removeTab(id); });
    else removeTab(id);
  }, [pendingTab, removeTab]);

  const handleCancelClose = useCallback(() => setPendingId(null), []);

  return { pendingTab, requestClose, handleSaveAndClose, handleDiscardAndClose, handleCancelClose };
}
