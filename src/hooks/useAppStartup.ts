import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import { useAppStore } from "../store";
import { ensureAutostart } from "../lib/autostart";
import { sessionLoaded } from "./useSession";
import { isTourCompleted, wasUpdated, recordSeenVersion } from "../lib/firstRun";
import { readFileEntry, type FileEntry } from "../lib/fileOps";
import { dragLeave, dragMove, dropAt } from "../lib/dropTargets";
import { whatsNewDialog } from "../lib/whatsNewDialog";
import { APP_VERSION } from "../config/app";
import { updater } from "../lib/updater";
import { routeOpenedPath } from "../lib/restoreRequest";
import { canAutoCheck, UPDATE_CHECK_INTERVAL_MS } from "../lib/updateSchedule";
import { OPEN_SETTINGS_EVENT, RUN_AI_ONBOARDING_EVENT, parseOpenSettingsDetail } from "../lib/settingsEvents";
import { countLaunch, maybeAskDefaultEditor } from "../lib/defaultEditor";

interface Options {
  setShowTour:     (show: boolean) => void;
  setShowAIOnboarding: (show: boolean) => void;
  setShowPalette:  (show: boolean) => void;
  setShowSearch:   (show: boolean) => void;
}

export interface AppStartupResult {
  /** True while a file is being dragged over the window (OS drag-and-drop). */
  dragOver: boolean;
}

/**
 * Bundles the "runs once around launch" effects that used to live inline in
 * App: autostart bootstrap, background update check, first-run tour /
 * post-update "What's New" note, opening a file passed via file-association
 * or CLI arg, OS drag-and-drop of files onto the window, and the window
 * CustomEvent bridge the Monaco editor uses to open the command palette /
 * global search (it swallows Ctrl+Shift+P / Ctrl+Shift+F internally and
 * re-dispatches them as events) and to replay the tour / What's New entry
 * points from Settings → General.
 *
 * Effects below are declared in the same order App previously declared them
 * in, so listener/timer registration order is unchanged.
 */
export function useAppStartup({
  setShowTour, setShowAIOnboarding, setShowPalette, setShowSearch,
}: Options): AppStartupResult {
  const openFilesAsTabs = useAppStore((s) => s.openFilesAsTabs);
  const autoUpdateCheck = useAppStore((s) => s.autoUpdateCheck);

  // Open "What's New", the release walk with its small animated pictures (ui/WhatsNewDialog).
  const openWhatsNew = useCallback(() => { whatsNewDialog.open(); }, []);

  // Launch at sign-in: made sure of on the first launch of every version (an update), unless the user turned it off.
  useEffect(() => { void ensureAutostart(); }, []);

  // Auto-check for app updates shortly after startup and then every hour (toggle in
  // Settings → About) — the app can stay in the tray for days. No-ops outside Tauri;
  // if an update exists the topbar pill appears.
  useEffect(() => {
    if (!autoUpdateCheck) return;
    const run = () => {
      if (!canAutoCheck(updater.getState().status)) return;
      void updater.check({ silent: true }).then((status) => {
        // Found one: fetch it quietly (the setting is read now, not when the timer started). It installs only on "Restart to update".
        if (status === "available" && useAppStore.getState().autoUpdateDownload) void updater.download();
      });
    };
    const t = setTimeout(run, 3000);
    const every = setInterval(run, UPDATE_CHECK_INTERVAL_MS);
    return () => { clearTimeout(t); clearInterval(every); };
  }, [autoUpdateCheck]);

  // Now and then, from the fourth launch: "open text files with Notiq?". A while after start, out of the way.
  useEffect(() => {
    const t = setTimeout(() => void maybeAskDefaultEditor(countLaunch()), 8000);
    return () => clearTimeout(t);
  }, []); // the timer is dropped on unmount, so a launch is counted once

  // First-run welcome tour + post-update "What's New" note. Both gate on
  // standalone localStorage flags (lib/firstRun) so a preferences reset won't
  // re-trigger them. At most one greets the user per launch: a fresh install
  // gets the tour (and silently records the version); an update opens the note.
  useEffect(() => {
    if (!isTourCompleted()) void sessionLoaded.then(() => setShowTour(true));
    else if (wasUpdated(APP_VERSION)) void sessionLoaded.then(openWhatsNew); // after restore, or hydrate() would drop it
    recordSeenVersion(APP_VERSION);
  }, [openWhatsNew]); // effectively run-once (openWhatsNew is stable)

  // On startup: open file passed via file-association / CLI arg
  useEffect(() => {
    invoke<string | null>("get_open_file").then(async (filePath) => {
      if (!filePath) return;
      if (routeOpenedPath(filePath)) return; // a vault backup: the restore dialog, not a text tab
      try {
        openFilesAsTabs([await readFileEntry(filePath)]);
      } catch { /* file unreadable — ignore */ }
    });
  }, []); // Init-once: reads from store via openFilesAsTabs (stable ref)

  // Drag-and-drop files from OS — uses Tauri's native webview drop event
  const [dragOver, setDragOver] = useState(false);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let dead = false;
    getCurrentWebview().onDragDropEvent(async (event) => {
      const p = event.payload;
      // Parts of the window can claim drops (lib/dropTargets, e.g. a vault entry's attachments):
      // over one, the "Drop files to open" overlay hides; a drop there goes to it, not to new tabs.
      if (p.type === "enter" || p.type === "over") {
        setDragOver(!dragMove(p.position));
      } else if (p.type === "leave") {
        dragLeave();
        setDragOver(false);
      } else if (p.type === "drop") {
        setDragOver(false);
        if (dropAt(p.paths, p.position)) return;
        const entries: FileEntry[] = [];
        for (const filePath of p.paths) {
          try {
            entries.push(await readFileEntry(filePath));
          } catch { /* skip unreadable / binary */ }
        }
        if (entries.length) openFilesAsTabs(entries);
      }
    }).then((fn) => { if (dead) fn(); else unlisten = fn; });
    // `dead`: StrictMode (dev) unmounts before the listener is registered; without it that listener is never
    // removed and every drop is handled twice.
    return () => { dead = true; unlisten?.(); };
  }, []); // Init-once: drag-drop listener registered at mount

  // Open the command palette / global search from the Monaco editor (which
  // swallows Ctrl+Shift+P / Ctrl+Shift+F internally and re-dispatches them as
  // events), replay the tour / What's New entry points from Settings → General,
  // open the Settings tab (`app:open-settings`, optional section / setting
  // deep link) and re-run the AI onboarding wizard (Settings → AI).
  useEffect(() => {
    const openPalette = () => setShowPalette(true);
    const openSearch = () => setShowSearch(true);
    // Settings is a tab, so nothing has to be closed before the tour or the note shows.
    const startTour = () => setShowTour(true);
    const showWhatsNew = () => openWhatsNew();
    const runAIOnboarding = () => setShowAIOnboarding(true);
    const openSettingsTab = (e: Event) => {
      const { section, settingId } = parseOpenSettingsDetail((e as CustomEvent).detail);
      useAppStore.getState().openSettings(section, settingId);
    };
    window.addEventListener("app:command-palette", openPalette);
    window.addEventListener("app:global-search", openSearch);
    window.addEventListener("app:start-tour", startTour);
    window.addEventListener("app:show-whats-new", showWhatsNew);
    window.addEventListener(RUN_AI_ONBOARDING_EVENT, runAIOnboarding);
    window.addEventListener(OPEN_SETTINGS_EVENT, openSettingsTab);
    return () => {
      window.removeEventListener("app:command-palette", openPalette);
      window.removeEventListener("app:global-search", openSearch);
      window.removeEventListener("app:start-tour", startTour);
      window.removeEventListener("app:show-whats-new", showWhatsNew);
      window.removeEventListener(RUN_AI_ONBOARDING_EVENT, runAIOnboarding);
      window.removeEventListener(OPEN_SETTINGS_EVENT, openSettingsTab);
    };
  }, [openWhatsNew]);

  return { dragOver };
}
