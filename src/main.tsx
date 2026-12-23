import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import "./App.css"; // load CSS synchronously for all windows (main + sticky notes)
import { QuickErrorBoundary, QuickLoading } from "./quick/QuickErrorBoundary";
import { PromptErrorBoundary } from "./autofill/PromptErrorBoundary";
import { installErrorCapture } from "./lib/errorLog";
import { installReloadBlock } from "./lib/blockReload";
import { installGlobalTooltips } from "./lib/globalTooltip";

// F5 / Ctrl+R would reload the window and drop the terminal and file manager connections.
installReloadBlock();
// Every `title` is shown by the app's own hover, not the webview's.
installGlobalTooltips();

const hash = window.location.hash;
const isStickyNote = hash.startsWith("#/sticky-note/");
const isStickyNotesList = hash === "#/sticky-notes-list";
const isQuickSearch = hash === "#/quick-search"; // 0.7.0 quick search
const isAutofillPrompt = hash === "#/autofill-prompt"; // browser-autofill approval window
const isRemoteFiles = hash.startsWith("#/remote-files"); // a saved server's file manager in its own window
const isSudoPrompt = hash === "#/sudo-prompt"; // a server's root request, in its own small window

// Every window's uncaught errors go to the local error log (Settings → About → Report a bug); nothing is sent.
installErrorCapture(isStickyNote || isStickyNotesList ? "sticky" : isQuickSearch ? "quick-search" : isAutofillPrompt ? "autofill" : isRemoteFiles ? "files" : isSudoPrompt ? "autofill" : "main");

if (isStickyNote) {
  // ── Sticky Note window ────────────────────────────────────────────────────
  const StickyNoteApp = lazy(() => import("./components/sticky-note/StickyNoteApp"));

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Suspense fallback={null}>
        <StickyNoteApp />
      </Suspense>
    </React.StrictMode>,
  );
} else if (isStickyNotesList) {
  // ── Sticky Notes List window ──────────────────────────────────────────────
  const StickyNotesListApp = lazy(() => import("./components/sticky-note/StickyNotesListApp"));

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Suspense fallback={null}>
        <StickyNotesListApp />
      </Suspense>
    </React.StrictMode>,
  );
} else if (isQuickSearch) {
  // ── Quick search popup (0.7.0, opened by the global hotkey) ──────────────
  // The boundary + loading state keep the window from ever sitting on a blank page (0.9.3).
  const QuickSearchApp = lazy(() => import("./quick/QuickSearchApp"));

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <QuickErrorBoundary>
        <Suspense fallback={<QuickLoading />}>
          <QuickSearchApp />
        </Suspense>
      </QuickErrorBoundary>
    </React.StrictMode>,
  );
} else if (isAutofillPrompt) {
  // Browser-autofill approval window (created hidden by Rust on the first request). It mounts none of
  // the main window's hooks (auto-lock, session lock, tour, updater): only the prompt itself.
  const AutofillPromptApp = lazy(() => import("./autofill/AutofillPromptApp"));

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <PromptErrorBoundary>
        <Suspense fallback={null}>
          <AutofillPromptApp />
        </Suspense>
      </PromptErrorBoundary>
    </React.StrictMode>,
  );
} else if (isSudoPrompt) {
  const SudoPromptApp = lazy(() => import("./components/vault/SudoPromptApp"));

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Suspense fallback={null}>
        <SudoPromptApp />
      </Suspense>
    </React.StrictMode>,
  );
} else if (isRemoteFiles) {
  // ── Remote file manager window ────────────────────────────────────────────
  const RemoteFilesApp = lazy(() => import("./components/remote/RemoteFilesApp"));

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Suspense fallback={null}>
        <RemoteFilesApp />
      </Suspense>
    </React.StrictMode>,
  );
} else {
  //── Main app window ───────────────────────────────────────────────────────
  import("./mainApp").then((m) => m.initMainApp());
  import("./quick/quickSearch").then((m) => m.initQuickSearchBridge()); // 0.7.0 quick search
}
