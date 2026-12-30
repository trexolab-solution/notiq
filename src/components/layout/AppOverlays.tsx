import { lazy, Suspense, useState } from "react";
import { isTourCompleted } from "../../lib/firstRun";

import { isNewItem, NEW_ITEM_DIALOG } from "../../lib/newItem";
import { ContextMenu } from "../ui/ContextMenu";
import type { Command } from "../ui/CommandPalette";
import { GlobalSearch } from "../ui/GlobalSearch";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { UpdateDialog } from "../ui/UpdateDialog";
import { WhatsNewDialog } from "../ui/WhatsNewDialog";
import { GuideDialog } from "../ui/GuideDialog";
import { UpdateNotice } from "../ui/UpdateNotice";
import { ExtensionNudge } from "../ui/ExtensionNudge";
import { ExtensionGuideDialog } from "../ui/ExtensionGuideDialog";
import { ServerDashboard } from "../vault/ServerDashboard";
import { QuickSwitcher } from "../ui/QuickSwitcher";
import { ExpiryReminder } from "../vault/ExpiryReminder";
import { TotpScanPrompt } from "../vault/TotpScanPrompt";
import { SshLinkHost } from "../terminal/SshLinkHost";
import { FileSelectionModal } from "../ui/FileSelectionModal";
import { ToastProvider } from "../ui/Toast";
import { VaultDialog } from "../vault/VaultDialog";
import { QuitGuard } from "../vault/QuitGuard";
import { AutofillPrompt } from "../vault/AutofillPrompt";
import { AutofillSavePrompt } from "../vault/AutofillSavePrompt";
import { VaultDestinationDialog } from "../vault/VaultDestinationDialog";
import { LegacyVaultImport } from "../vault/LegacyVaultImport";
import { ShareStartDialog } from "../ui/settings/ShareStartDialog";

import type { CtxMenuState } from "../../hooks/useGlobalContextMenu";
import type { Tab } from "../../types";
import type { FileEntry } from "../../lib/fileOps";
import { unsavedCloseText } from "../../lib/closeGuard";

const AIOnboarding = lazy(() =>
  import("../ai/AIOnboarding").then((m) => ({ default: m.AIOnboarding }))
);
const Tour = lazy(() => import("../tour/Tour"));
const WelcomeWizard = lazy(() => import("../tour/WelcomeWizard"));

function TourHost({ onClose }: { onClose: () => void }) {
  const [completed] = useState(isTourCompleted);
  return completed ? <Tour onClose={onClose} /> : <WelcomeWizard onClose={onClose} />;
}

interface Props {
  ctxMenu:               CtxMenuState | null;
  closeCtxMenu:          () => void;

  showAIOnboarding:      boolean;
  setShowAIOnboarding:   (show: boolean) => void;

  showTour:              boolean;
  setShowTour:           (show: boolean) => void;

  showPalette:           boolean;
  setShowPalette:        (show: boolean) => void;
  buildCommands:         () => Command[];
  /** Query-driven palette entries (matching settings). */
  queryCommands:         (query: string) => Command[];

  showSearch:            boolean;
  setShowSearch:         (show: boolean) => void;
  tabs:                  Tab[];
  navigateToNote:        (tabId: string, searchText?: string, line?: number) => void;

  fileSelection:         { files: FileEntry[]; folderPath?: string } | null;
  setFileSelection:      (sel: { files: FileEntry[]; folderPath?: string } | null) => void;
  openFilesAsTabs:       (files: FileEntry[]) => void;

  pendingTab:            Tab | null;
  handleSaveAndClose:    () => Promise<void>;
  handleDiscardAndClose: () => void;
  handleCancelClose:     () => void;

  dragOver:              boolean;
}

/**
 * Every top-level overlay/modal App can show: the shared context menu,
 * AI onboarding, the first-run tour, command palette, global
 * search, the file-selection modal, close-tab confirmation dialogs, the
 * update dialog, toast host, and the drag-and-drop overlay. Extracted from
 * App — purely presentational, all state lives in App and is threaded
 * through as props.
 */
export function AppOverlays({
  ctxMenu, closeCtxMenu,
  showAIOnboarding, setShowAIOnboarding,
  showTour, setShowTour,
  showPalette, setShowPalette, buildCommands, queryCommands,
  showSearch, setShowSearch, tabs, navigateToNote,
  fileSelection, setFileSelection, openFilesAsTabs,
  pendingTab, handleSaveAndClose, handleDiscardAndClose, handleCancelClose,
  dragOver,
}: Props) {
  return (
    <>
      {ctxMenu && (
        <ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={ctxMenu.items} keepFocus={ctxMenu.keepFocus} onClose={closeCtxMenu} />
      )}

      {showAIOnboarding && (
        <Suspense fallback={null}>
          <AIOnboarding onClose={() => setShowAIOnboarding(false)} />
        </Suspense>
      )}

      {showTour && (
        <Suspense fallback={null}>
          <TourHost onClose={() => setShowTour(false)} />
        </Suspense>
      )}

      {showPalette && (
        <QuickSwitcher commands={buildCommands()} queryCommands={queryCommands} onClose={() => setShowPalette(false)} />
      )}

      {showSearch && (
        <GlobalSearch
          tabs={tabs}
          onJump={(tabId, query, line) => navigateToNote(tabId, query, line)}
          onClose={() => setShowSearch(false)}
        />
      )}

      {fileSelection && (
        <FileSelectionModal
          files={fileSelection.files}
          folderPath={fileSelection.folderPath}
          onConfirm={(selected) => {
            setFileSelection(null);
            openFilesAsTabs(selected);
          }}
          onCancel={() => setFileSelection(null)}
        />
      )}

      {pendingTab && (
        isNewItem(pendingTab) ? (
          <ConfirmDialog {...NEW_ITEM_DIALOG} detail={pendingTab.title} onConfirm={() => { void handleSaveAndClose(); }}
                         onDiscard={handleDiscardAndClose} onCancel={handleCancelClose} />
        ) : pendingTab.kind === "whiteboard" ? (
          <ConfirmDialog
            title="Close whiteboard?"
            message="This whiteboard has drawings. Closing the tab will permanently delete the canvas data."
            detail={pendingTab.title}
            icon="whiteboard"
            confirmLabel="Discard & Close"
            danger
            onConfirm={handleDiscardAndClose}
            onCancel={handleCancelClose}
          />
        ) : (
          <ConfirmDialog
            title="Unsaved changes"
            message={unsavedCloseText(pendingTab).message}
            detail={pendingTab.title}
            icon="file"
            confirmLabel={unsavedCloseText(pendingTab).confirmLabel}
            discardLabel="Don't save"
            cancelLabel="Cancel"
            onConfirm={handleSaveAndClose}
            onDiscard={handleDiscardAndClose}
            onCancel={handleCancelClose}
          />
        )
      )}

      <UpdateNotice />
      <ExtensionNudge />
      <ExtensionGuideDialog />
      <SshLinkHost />
      <ServerDashboard />
      <ExpiryReminder />
      <UpdateDialog />
      <WhatsNewDialog />
      <GuideDialog />

      <VaultDialog />
      <QuitGuard />
      <AutofillPrompt />
      <AutofillSavePrompt />
      <TotpScanPrompt />
      <VaultDestinationDialog />
      <LegacyVaultImport />
      <ShareStartDialog />

      <ToastProvider />

      {/* Drag-and-drop overlay */}
      {dragOver && (
        <div className="drop-overlay">
          <div className="drop-overlay-label">Drop files to open</div>
        </div>
      )}
    </>
  );
}
