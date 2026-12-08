import { useCallback } from "react";
import {
  FileText as FileIcon, FilePlus, FolderOpen, Save, Settings as SettingsIcon,
  Network as NetworkIcon, Palette, MessageSquare as ChatIcon, SquarePen, PenLine, SpellCheck, Heading,
  Search as SearchIcon, Lock as LockIcon, Unlock as UnlockIcon, BookOpen, Puzzle, Gauge, ShieldCheck, Rocket,
} from "lucide-react";
import type { Command } from "../components/ui/CommandPalette";
import { guideDialog } from "../lib/guideDialog";
import { extensionGuide } from "../lib/extensionGuide";
import { useAppStore } from "../store";
import { useVaultStore } from "../store/vaultStore";
import { createVaultEntry, NEW_ENTRY_OPTIONS } from "../lib/vaultCreate";
import type { Tab, ThemeId } from "../types";
import { THEMES } from "../lib/themes";
import { getActiveEditor } from "../lib/activeEditor";
import { aiBlockedFor } from "../lib/ai/access";
import { aiContinue, aiSummarize, aiFixGrammar, aiGenerateTitle } from "../lib/ai/actions";
import { SECTION_LABELS, SECTION_ORDER, type SectionId } from "../lib/settingsIndex";
import { buildSyncCommands } from "../lib/syncCommands";
import { requestSyncSetup, syncSettingsRow } from "../lib/syncSurfaces";
import { useSyncStore } from "../lib/vaultSync";
import { runSyncNow } from "../components/layout/SyncPopover";
import { quickToggleShare, useShareStore } from "../lib/webdavShare";
import { serverDashboard } from "../lib/serverDashboard";
import { healthDialog } from "../lib/healthDialog";

interface UseCommandsDeps {
  tabs: Tab[];
  activeTabId: string | null;
  aiEnabled: boolean;
  addTab: (overrides?: Partial<Tab>) => void;
  setActiveTab: (id: string) => void;
  handleNewWhiteboard: () => void;
  handleOpenMultiple: () => Promise<void>;
  handleOpenFolder: () => Promise<void>;
  saveTabToFile: (id: string) => Promise<boolean>;
  setTheme: (id: ThemeId) => void;
  toggleAiChat: () => void;
  onOpenSettings: () => void;
  /** Opens the Settings tab at a section (store `openSettings`). */
  openSettings: (section?: SectionId, settingId?: string) => void;
  onOpenSearch: () => void;
}

/**
 * Builds the command-palette command list from the current app state.
 * Extracted from App so the (large) command catalog lives on its own.
 */
export function useCommands(deps: UseCommandsDeps): () => Command[] {
  const {
    tabs, activeTabId, aiEnabled,
    addTab, setActiveTab,
    handleNewWhiteboard, handleOpenMultiple, handleOpenFolder,
    saveTabToFile, setTheme, toggleAiChat, onOpenSettings, openSettings, onOpenSearch,
  } = deps;

  return useCallback((): Command[] => {
    const cmds: Command[] = [];

    // Open tabs → switch
    for (const t of tabs) {
      cmds.push({
        id: `tab:${t.id}`,
        label: t.title || "Untitled",
        group: "Tabs",
        hint: t.filePath ? t.filePath.replace(/\\/g, "/").split("/").slice(-2).join("/") : undefined,
        trailing: t.id === activeTabId ? "current" : undefined,
        icon: t.kind === "settings" ? <SettingsIcon size={14} /> : t.kind === "files" ? <FolderOpen size={14} /> : <FileIcon size={14} />,
        run: () => setActiveTab(t.id),
      });
    }

    // App actions
    cmds.push(
      { id: "act:new-note", label: "New Note", group: "Actions", icon: <FilePlus size={14} />, trailing: "Ctrl+N", run: () => addTab() },
      { id: "act:new-wb", label: "New Whiteboard", group: "Actions", icon: <SquarePen size={14} />, trailing: "Ctrl+3", run: handleNewWhiteboard },
      { id: "act:search", label: "Search in Notes", group: "Actions", icon: <SearchIcon size={14} />, trailing: "Ctrl+Shift+F", run: onOpenSearch },
      { id: "act:open", label: "Open File(s)", group: "Actions", icon: <FolderOpen size={14} />, trailing: "Ctrl+O", run: handleOpenMultiple },
      { id: "act:open-folder", label: "Open Folder", group: "Actions", icon: <FolderOpen size={14} />, run: handleOpenFolder },
      { id: "act:save", label: "Save", group: "Actions", icon: <Save size={14} />, trailing: "Ctrl+S", run: () => { if (activeTabId) saveTabToFile(activeTabId); } },
      { id: "act:chat", label: "Toggle AI Chat", group: "Actions", icon: <ChatIcon size={14} />, run: toggleAiChat },
      ...NEW_ENTRY_OPTIONS.map((o) => ({
        id: `vault:new-${o.kind}`, label: `Vault: New ${o.label}`, group: "Vault", icon: <LockIcon size={14} />,
        run: () => { void createVaultEntry(o.kind); },
      })),
      { id: "vault:lock-note", label: "Vault: Lock This Note", group: "Vault", icon: <LockIcon size={14} />, run: () => { if (activeTabId) void useAppStore.getState().lockTabToVault(activeTabId); } },
      { id: "vault:lock", label: "Vault: Lock Now", group: "Vault", icon: <LockIcon size={14} />, run: () => { void useAppStore.getState().lockVault(); } },
      { id: "vault:unlock", label: "Vault: Unlock", group: "Vault", icon: <UnlockIcon size={14} />, run: () => { void useVaultStore.getState().ensureUnlocked(); } },
      ...buildSyncCommands(useSyncStore.getState().status, useVaultStore.getState(), {
        syncNow: () => { void runSyncNow(); },
        openSettings: () => openSettings("vault", syncSettingsRow(useSyncStore.getState().status)),
        // The set-up decision flow (sign-in, then create / open / upload) takes over.
        connect: requestSyncSetup,
      }),
      { id: "share:toggle", label: useShareStore.getState().info ? "WebDAV: Stop sharing" : "WebDAV: Start sharing", group: "Actions", icon: <NetworkIcon size={14} />,
        run: () => { void quickToggleShare(openSettings); } },
      ...(useShareStore.getState().info ? [{ id: "share:qr", label: "WebDAV: Show QR code", group: "Actions", icon: <NetworkIcon size={14} />,
        run: () => openSettings("share", "share.enabled") }] : []),
      { id: "vault:browser-extension", label: "Set up browser extension", group: "Vault", hint: "autofill chrome edge brave firefox passwords install", icon: <Puzzle size={14} />,
        run: () => extensionGuide.open() },
      { id: "vault:server-dashboard", label: "Server dashboard", group: "Vault", hint: "ssh servers status cpu memory ram disk uptime monitor online", icon: <Gauge size={14} />,
        run: () => serverDashboard.open() },
      { id: "vault:health", label: "Vault health", group: "Vault", hint: "weak reused breached passwords expiring expired certificate card license renew", icon: <ShieldCheck size={14} />,
        run: () => { void useVaultStore.getState().ensureUnlocked().then((ok) => ok && healthDialog.open()); } },
      { id: "help:get-started", label: "Getting started checklist", group: "Actions", hint: "onboarding first steps setup tour", icon: <Rocket size={14} />,
        run: () => window.dispatchEvent(new Event("onboarding:open")) },
      { id: "help:guide", label: "Open the Guide", group: "Actions", hint: "help tutorial how to get started editor vault sync ssh terminal tunnel phone", icon: <BookOpen size={14} />,
        run: () => guideDialog.open() },
      { id: "act:settings", label: "Open Settings", group: "Actions", icon: <SettingsIcon size={14} />, trailing: "Ctrl+,", run: onOpenSettings },
    );

    // Jump straight to a Settings section.
    for (const id of SECTION_ORDER) {
      cmds.push({
        id: `settings:${id}`, label: `Settings: ${SECTION_LABELS[id]}`, group: "Settings",
        icon: <SettingsIcon size={14} />, run: () => openSettings(id),
      });
    }

    // AI actions (only when an editor exists + AI is on)
    if (aiEnabled && getActiveEditor() && !aiBlockedFor(getActiveEditor()?.getModel())) {
      cmds.push(
        { id: "ai:continue", label: "AI: Continue Writing", group: "AI", icon: <PenLine size={14} />, run: () => { const e = getActiveEditor(); if (e) void aiContinue(e); } },
        { id: "ai:summarize", label: "AI: Summarize Note", group: "AI", icon: <FileIcon size={14} />, run: () => { const e = getActiveEditor(); if (e) void aiSummarize(e); } },
        { id: "ai:grammar", label: "AI: Fix Grammar", group: "AI", icon: <SpellCheck size={14} />, run: () => { const e = getActiveEditor(); if (e) void aiFixGrammar(e); } },
        { id: "ai:title", label: "AI: Generate Title", group: "AI", icon: <Heading size={14} />, run: () => { const e = getActiveEditor(); if (e) void aiGenerateTitle(e); } },
      );
    }

    // Themes
    for (const th of Object.values(THEMES)) {
      cmds.push({
        id: `theme:${th.id}`,
        label: `Theme: ${th.label}`,
        group: "Theme",
        icon: <Palette size={14} />,
        run: () => setTheme(th.id),
      });
    }

    return cmds;
  }, [tabs, activeTabId, aiEnabled, addTab, setActiveTab, handleNewWhiteboard, handleOpenMultiple, handleOpenFolder, saveTabToFile, setTheme, toggleAiChat, onOpenSettings, openSettings, onOpenSearch]);
}
