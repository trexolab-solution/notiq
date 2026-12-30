import React, { useEffect, useMemo, useState } from "react";
import { HardDrive, SquareTerminal } from "lucide-react";
import { Spinner } from "../ui/Loading";
import { useAppStore } from "../../store";
import { isStructuredEntryTab } from "../../lib/entryName";
import { isVaultPath } from "../../lib/vault";
import { Tooltip } from "../ui/Tooltip";
import { NotificationBell } from "../ui/NotificationBell";
import { SyncIndicator } from "./SyncIndicator";
import { endAdminAccess, useAdminFiles } from "../../lib/adminFile";
import { GetStarted } from "./GetStarted";
import { ShareIndicator } from "./ShareIndicator";
import { SyncPopoverHost, useSyncPopoverStore } from "./SyncPopover";
import { useSyncStatus } from "../../lib/vaultSync";
import { useVaultStore } from "../../store/vaultStore";
import { subscribeBusyDelayed } from "../../lib/ai/activity";
import { APP_NAME, APP_VERSION } from "../../config/app";

/** True while AI work is in flight, with delayed-show timing so quick
 *  autocomplete responses never flash the indicator. */
function useAiBusy(): boolean {
  const [busy, setBusy] = useState(false);
  useEffect(() => subscribeBusyDelayed(setBusy), []);
  return busy;
}

const MODE_LABEL: Record<string, string> = {
  markdown: "Source",
  preview:  "Preview",
  live:     "Live",
};

interface Props {
  terminalOpen:     boolean;
  onToggleTerminal: () => void;
}

export const StatusBar = React.memo(function StatusBar({
  terminalOpen,
  onToggleTerminal,
}: Props) {
  const tabs        = useAppStore((s) => s.tabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const themeId     = useAppStore((s) => s.themeId);
  const activeTab   = tabs.find((t) => t.id === activeTabId);
  const adminPaths  = useAdminFiles((s) => s.paths);
  const adminPath   = activeTab?.filePath && adminPaths.includes(activeTab.filePath.replace(/\\/g, "/")) ? activeTab.filePath : null;
  const aiBusy      = useAiBusy();
  const syncStatus  = useSyncStatus();
  const vaultExists = useVaultStore((s) => s.exists);
  const toggleSyncPopover = useSyncPopoverStore((s) => s.toggle);
  const syncPopoverAtIndicator = useSyncPopoverStore((s) => s.open && !!s.anchor?.closest(".status-bar"));
  // The indicator shows whenever a vault exists, so make sure that's known even before the vault panel opens.
  useEffect(() => { void useVaultStore.getState().refresh(); }, []);

  const entry = activeTab && isStructuredEntryTab(activeTab);
  const showStats = activeTab?.kind === "note" && !entry && !activeTab.vaultLocked;
  const { words, chars } = useMemo(() => {
    if (!showStats) return { words: 0, chars: 0 };
    const plain = activeTab.content
      .replace(/```[\s\S]*?```/g, " ").replace(/`[^`]+`/g, " ")
      .replace(/#{1,6}\s/g, "").replace(/[*_~\[\]()>]/g, "")
      .trim();
    return {
      words: plain ? plain.split(/\s+/).filter(Boolean).length : 0,
      chars: activeTab.content.length,
    };
  }, [activeTab, showStats]);

  const shortPath = useMemo(() => {
    if (!activeTab?.filePath) return null;
    const parts = activeTab.filePath.replace(/\\/g, "/").split("/");
    // Locked notes: show only the note's name, never where the vault lives on disk.
    if (isVaultPath(activeTab.filePath)) return (parts[parts.length - 1] ?? "").replace(/\.nqv$/i, "");
    return parts.length > 2 ? `\u2026/${parts.slice(-2).join("/")}` : activeTab.filePath;
  }, [activeTab]);

  return (
    <div className="status-bar">
      {/* Left: terminal toggle + cursor position + word/char counts */}
      <div className="status-group">
        <Tooltip content="Toggle Terminal" shortcut="Ctrl+`">
          <button
            className={`status-terminal-btn${terminalOpen ? " is-active" : ""}`}
            onClick={onToggleTerminal}
          >
            <SquareTerminal size={12} />
            <span>Terminal</span>
          </button>
        </Tooltip>
        <GetStarted />

        {showStats ? (
          <>
            <span className="status-item">
              Ln {activeTab.cursorPosition.line}:{activeTab.cursorPosition.column}
            </span>
            <span className="status-item">{words.toLocaleString()} words</span>
            <span className="status-item">{chars.toLocaleString()} chars</span>
          </>
        ) : (
          !activeTab && <span className="status-item">Smart Note</span>
        )}
      </div>

      {/* Right: AI activity + save state + mode + theme */}
      <div className="status-group">
        {aiBusy && (
          <span className="status-item status-ai-indicator" role="status" aria-live="polite">
            <Spinner size={11} />
            Thinking…
          </span>
        )}
        <ShareIndicator />
        <SyncIndicator status={syncStatus} vaultExists={vaultExists} expanded={syncPopoverAtIndicator} onOpen={toggleSyncPopover} />
        <SyncPopoverHost />
        {adminPath && (
          <button type="button" className="status-tag cursor-pointer !text-[var(--color-warning)]"
                  title="Notiq has administrator access to this file until you close it. Click to end that access."
                  aria-label="End administrator access to this file"
                  onClick={() => { void endAdminAccess(adminPath); }}>
            Admin ✕
          </button>
        )}
        {activeTab?.kind === "settings" && <span className="status-tag">Settings</span>}
        {activeTab?.kind === "files" && <span className="status-tag">Remote files</span>}
        {activeTab && activeTab.kind !== "settings" && activeTab.kind !== "files" && (
          <>
            {activeTab.kind === "whiteboard" ? (
              <span className="status-item">Auto-saved</span>
            ) : activeTab.isDirty ? (
              <span className="status-item unsaved">● Unsaved</span>
            ) : shortPath ? (
              <span className="status-item saved">
                <HardDrive size={9} />
                {shortPath}
              </span>
            ) : (
              <span className="status-item">In memory</span>
            )}

            <span className="status-tag">
              {activeTab.kind === "whiteboard"
                ? "Whiteboard"
                : activeTab.vaultLocked ? "Locked"
                : entry ? activeTab.vaultExt?.toUpperCase()
                : (MODE_LABEL[activeTab.editorMode] ?? activeTab.editorMode)}
            </span>
          </>
        )}
        <span className="status-item" style={{ textTransform: "capitalize" }}>{themeId}</span>

        <span className="status-separator" />
        <span className="status-item status-brand">
          {APP_NAME} v{APP_VERSION} &mdash; by TrexoLab
        </span>
        <NotificationBell />
      </div>
    </div>
  );
});
