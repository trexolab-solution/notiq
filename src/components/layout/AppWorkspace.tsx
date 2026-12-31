import { WorkspaceRestore } from "./WorkspaceRestore";
import { lazy, Suspense, useEffect } from "react";
import { listen } from "@tauri-apps/api/event";

import { Sidebar } from "./Sidebar";
import { TabBar } from "./TabBar";
import { NoteActions } from "./NoteActions";
import { WhiteboardActions } from "./WhiteboardActions";
import { ViewLoader } from "./ViewLoader";
import { EditorContainer } from "../editor/EditorContainer";
import { maybeShowTrayNotice } from "./trayNotice";
import { RemoteFilesPanel } from "../remote/RemoteFilesPanel";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import { useShallow } from "zustand/shallow";
import { useAppStore } from "../../store";
import { isFilesTab } from "../../lib/tabKinds";
import { openRemoteFilesWindow } from "../../lib/remoteFilesWindow";
import { unlockFromCurtain } from "../../lib/unlockFromCurtain";
import { requestSshSession } from "../../lib/sshTerminalRequest";

import type { Tab } from "../../types";
import type { UseTerminalPanelResult } from "../../hooks/useTerminalPanel";

const TerminalPanel = lazy(() =>
  import("../terminal/TerminalPanel").then((m) => ({ default: m.TerminalPanel }))
);
const Whiteboard = lazy(() =>
  import("../whiteboard/Whiteboard").then((m) => ({ default: m.Whiteboard }))
);
const SettingsPage = lazy(() =>
  import("../settings/SettingsPage").then((m) => ({ default: m.SettingsPage }))
);
const AIChatPanel = lazy(() =>
  import("../ai/AIChatPanel").then((m) => ({ default: m.AIChatPanel }))
);

interface Props {
  onNewWhiteboard:     () => void;
  requestClose:       (id: string) => void;
  activeTab:           Tab | undefined;
  onLinkedWhiteboard:  () => void;
  term:                UseTerminalPanelResult;
  aiChatMounted:       boolean;
  aiChatOpen:          boolean;
  aiChatWidth:         number;
  onAiChatResizeStart: (e: React.MouseEvent) => void;
  onCloseAiChat:       () => void;
}

/**
 * The app's main workspace: sidebar, tab bar, the editor / whiteboard, the terminal panel, and the docked AI chat panel. Extracted from
 * App — purely presentational, all state lives in App and is threaded
 * through as props.
 */
export function AppWorkspace({
  onNewWhiteboard, requestClose,
  activeTab, onLinkedWhiteboard, term,
  aiChatMounted, aiChatOpen, aiChatWidth, onAiChatResizeStart, onCloseAiChat,
}: Props) {
  const filesTabs = useAppStore(useShallow((s) => s.tabs.filter(isFilesTab)));

  // Every close path (OS X button, Alt+F4) hides to the tray via the Rust handler, which emits this.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen("vault-window-hidden", () => { maybeShowTrayNotice(); })
      .then((fn) => { if (cancelled) fn(); else unlisten = fn; })
      .catch(() => {});
    return () => { cancelled = true; unlisten?.(); };
  }, []);
  return (
    <div className="app-body">
      <WorkspaceRestore term={term}/>
      <Sidebar onNewWhiteboard={onNewWhiteboard} />

      <div className="app-content-column">

        {/* ── Tab Bar ───────────────────────────────────────────────── */}
        <div className="tab-bar-row">
          <TabBar onCloseTab={requestClose} />

          {activeTab?.kind === "note" && (
            <NoteActions tab={activeTab} onLinkedWhiteboard={onLinkedWhiteboard} />
          )}

          {activeTab?.kind === "whiteboard" && (
            <WhiteboardActions tab={activeTab} />
          )}
        </div>

        {/* ── Main + terminal row (flex direction follows terminal layout) ── */}
        <div className={`app-main-row ${term.layout}`}>
          <main className="app-main">
            {activeTab?.kind === "whiteboard" ? (
              <ErrorBoundary>
                <Suspense fallback={<ViewLoader />}>
                  <Whiteboard tabId={activeTab.id} linkedNoteId={activeTab.linkedNoteId} />
                </Suspense>
              </ErrorBoundary>
            ) : activeTab?.kind === "settings" ? (
              <ErrorBoundary>
                <Suspense fallback={<div className="settings-page" aria-busy="true" />}>
                  <SettingsPage tabId={activeTab.id} />
                </Suspense>
              </ErrorBoundary>
            ) : activeTab?.kind === "files" ? null : (
              <EditorContainer />
            )}

            {/* Remote file managers stay mounted while another tab is shown, so the connection and the folder survive a switch. */}
            {filesTabs.map((t) => {
              const shown = activeTab?.id === t.id;
              const title = t.title.replace(/^Files · /, "");
              return (
                <div key={t.id} className="flex-1 min-h-0 min-w-0" style={{ display: shown ? "block" : "none" }}>
                  <ErrorBoundary>
                    <RemoteFilesPanel
                      target={{ path: t.remote!.path, auth: t.remote!.auth, title }}
                      active={shown}
                      onUnlock={() => void unlockFromCurtain()}
                      onOpenTerminal={requestSshSession}
                      onPopOut={() => { useAppStore.getState().removeTab(t.id); void openRemoteFilesWindow({ path: t.remote!.path, auth: t.remote!.auth, title }); }}
                    />
                  </ErrorBoundary>
                </div>
              );
            })}
          </main>

          {/* ── Terminal panel ────────────────────────────────────────── */}
          {term.mounted && (
            <div
              className="terminal-section"
              style={
                term.layout === "horizontal"
                  ? { height: term.isOpen ? term.height : 0 }
                  : { width:  term.isOpen ? term.width  : 0 }
              }
            >
              <div
                className="terminal-resize-handle"
                onMouseDown={term.onResizeDrag}
              />
              <ErrorBoundary>
                <Suspense fallback={null}>
                  <TerminalPanel
                    ref={term.panelRef}
                    isOpen={term.isOpen}
                    onClose={term.close}
                    layout={term.layout}
                    onToggleLayout={term.toggleLayout}
                  />
                </Suspense>
              </ErrorBoundary>
            </div>
          )}
        </div>

      </div>

      {/* ── AI Chat panel (docked right, resizable) ───────────────────────
          Stays mounted once first opened and is hidden with display:none when
          closed, so the in-progress conversation survives panel toggles. */}
      {aiChatMounted && (
        <div
          className="ai-chat-section"
          style={{ width: aiChatWidth, display: aiChatOpen ? undefined : "none" }}
        >
          <div className="ai-chat-resize-handle" onMouseDown={onAiChatResizeStart} />
          <ErrorBoundary>
            <Suspense fallback={null}>
              <AIChatPanel onClose={onCloseAiChat} />
            </Suspense>
          </ErrorBoundary>
        </div>
      )}
    </div>
  );
}
