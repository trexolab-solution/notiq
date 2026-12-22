import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { LoginEntryEditor } from "../vault/LoginEntryEditor";
import { LOGIN_EXT } from "../../lib/loginEntry";
import { isVaultPath } from "../../lib/vault";
import { SECRET_KINDS } from "../../lib/secretEntry";
import { SecretEntryEditor } from "../vault/SecretEntryEditor";
import { SshEntryEditor } from "../vault/SshEntryEditor";
import { RecoveryCodesEditor } from "../vault/RecoveryCodesEditor";
import { CODES_EXT } from "../../lib/recoveryCodes";
import { FileText, Plus } from "lucide-react";
import { useAppStore } from "../../store";
import type { PreviewHandle } from "./MarkdownPreview";
import { PreviewSearchBar } from "./PreviewSearchBar";
import { NoteWidthHandle } from "./NoteWidthHandle";
import { Button } from "../ui/Button";
import { getLanguageFromPath, isMarkdownLike } from "../../lib/language";
import { displayPathOf } from "../../lib/vault";
import { LockedNoteView } from "../vault/LockedNoteView";

// Monaco and the markdown renderer (react-markdown, katex, highlight.js) are heavy; load them on first use.
const LiveMarkdownEditor = lazy(() => import("./live/LiveMarkdownEditor"));
const MonacoMarkdownEditor = lazy(() =>
  import("./MonacoMarkdownEditor").then((m) => ({ default: m.MonacoMarkdownEditor }))
);
const MarkdownPreview = lazy(() =>
  import("./MarkdownPreview").then((m) => ({ default: m.MarkdownPreview }))
);

const PaneFallback = () => <div className="flex-1 min-h-0 bg-[var(--color-editor-bg)]" />;

export const EditorContainer = React.memo(function EditorContainer() {
  const tabs        = useAppStore((s) => s.tabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const themeId     = useAppStore((s) => s.themeId);
  const addTab      = useAppStore((s) => s.addTab);

  const activeTab = useMemo(() => tabs.find((t) => t.id === activeTabId), [tabs, activeTabId]);

  const previewOnlyHandleRef = useRef<PreviewHandle>(null);

  // ── Preview search ────────────────────────────────────────────────────────
  const [previewSearchOpen, setPreviewSearchOpen] = useState(false);
  const [previewSearchContainerEl, setPreviewSearchContainerEl] = useState<HTMLElement | null>(null);

  // Close search when tab changes
  useEffect(() => { setPreviewSearchOpen(false); }, [activeTabId]);

  // Ctrl+F in Preview opens our own search (Source and Live have their own).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.key.toLowerCase() !== "f") return;
      if (!activeTab) return;
      if (!isMarkdownLike(displayPathOf(activeTab)) || activeTab.editorMode !== "preview") return;
      e.preventDefault();
      e.stopPropagation();
      setPreviewSearchContainerEl(previewOnlyHandleRef.current?.getContainerEl() ?? null);
      setPreviewSearchOpen(true);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [activeTab]);

  // ── Empty state ───────────────────────────────────────────────────────────
  if (!activeTab) {
    return (
      <div data-tour="editor" className="flex-1 flex flex-col items-center justify-center gap-5 select-none bg-[var(--color-editor-bg)]">
        <div
          className="flex items-center justify-center w-14 h-14 rounded-2xl"
          style={{
            background: "color-mix(in srgb, var(--color-primary) 12%, var(--color-bg-secondary))",
            color: "var(--color-primary)",
          }}
        >
          <FileText size={24} strokeWidth={1.5} />
        </div>

        <div className="text-center">
          <p className="text-sm font-semibold mb-1 text-[var(--color-text)]">
            No note open
          </p>
          <p className="text-xs mb-4 text-[var(--color-text-muted)]">
            Create a new note or open an existing file
          </p>
          <Button variant="primary" size="sm" icon={<Plus size={13} />} onClick={() => addTab()}>
            New note
          </Button>
        </div>

        <div className="grid grid-cols-3 gap-x-5 gap-y-1.5 text-xs mt-1 text-[var(--color-text-muted)]">
          {[["Ctrl+N", "New"], ["Ctrl+O", "Open"], ["Ctrl+S", "Save"]].map(([k, l]) => (
            <span key={k} className="flex items-center gap-1.5">
              <kbd className="px-1.5 py-0.5 rounded font-mono text-[10px] bg-[var(--color-bg-secondary)] border border-[var(--color-border)]">
                {k}
              </kbd>
              {l}
            </span>
          ))}
        </div>
      </div>
    );
  }

  // Secure Vault: a locked note shows no content at all — only the unlock screen.
  if (activeTab.vaultLocked) return <LockedNoteView tab={activeTab} />;
  if (activeTab.vaultExt === LOGIN_EXT && isVaultPath(activeTab.filePath)) return <LoginEntryEditor tab={activeTab} />;
  if (activeTab.vaultExt === "ssh" && isVaultPath(activeTab.filePath)) return <SshEntryEditor tab={activeTab} />;
  if (activeTab.vaultExt === CODES_EXT && isVaultPath(activeTab.filePath)) return <RecoveryCodesEditor tab={activeTab} />;
  if (activeTab.vaultExt && SECRET_KINDS[activeTab.vaultExt] && isVaultPath(activeTab.filePath)) {
    return <SecretEntryEditor tab={activeTab} kind={activeTab.vaultExt} />;
  }

  const shownPath     = displayPathOf(activeTab);
  const language      = activeTab.language ?? getLanguageFromPath(shownPath);
  const isMdNote      = isMarkdownLike(shownPath) && !activeTab.language;
  const { id, content, editorMode } = activeTab;
  const effectiveMode = isMdNote ? editorMode : "markdown";

  // Full-width Monaco pane (source mode, and every file that is not markdown)
  const MonacoPane = (
    <div className="flex-1 min-h-0 overflow-hidden flex flex-col bg-[var(--color-editor-bg)]">
      <Suspense fallback={<PaneFallback />}>
        <MonacoMarkdownEditor
          tabId={id} content={content} themeId={themeId}
          language={language} horizontalPadding showToolbar={!isMdNote}
        />
      </Suspense>
    </div>
  );

  return (
    <div data-tour="editor" className="flex flex-col flex-1 min-h-0 overflow-hidden">
      <div className="flex flex-1 min-h-0 overflow-hidden">
        {effectiveMode === "markdown" && MonacoPane}

        {effectiveMode === "live" && (
          <div className="flex-1 min-h-0 overflow-hidden flex flex-col bg-[var(--color-editor-bg)]">
            <Suspense fallback={<PaneFallback />}>
              <LiveMarkdownEditor key={id} tabId={id} content={content} />
            </Suspense>
          </div>
        )}

        {effectiveMode === "preview" && (
          <div className="relative flex flex-col flex-1 min-h-0 overflow-hidden">
            {previewSearchOpen && (
              <PreviewSearchBar
                containerEl={previewSearchContainerEl}
                onClose={() => setPreviewSearchOpen(false)}
              />
            )}
            <Suspense fallback={<PaneFallback />}>
              <MarkdownPreview ref={previewOnlyHandleRef} content={content} />
            </Suspense>
            <NoteWidthHandle fallback="100%" />
          </div>
        )}
      </div>
    </div>
  );
});
