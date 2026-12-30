export type EditorMode = "markdown" | "preview" | "live";
/** "settings" is the singleton Settings editor tab (no file, never dirty, no content). */
export type TabKind    = "note" | "whiteboard" | "settings" | "files";

export type AutoClosingBrackets  = "always" | "beforeWhitespace" | "never";
export type RenderWhitespace     = "none" | "boundary" | "selection" | "trailing" | "all";
export type RenderLineHighlight  = "none" | "gutter" | "line" | "all";
export type EditorCursorStyle    = "line" | "block" | "underline" | "line-thin" | "block-outline" | "underline-thin";
export type EditorCursorBlinking = "blink" | "smooth" | "phase" | "expand" | "solid";
export type TerminalCursorStyle  = "block" | "underline" | "bar";
export type TerminalLayout       = "horizontal" | "vertical";

/** Built-in provider IDs — for type narrowing in switch statements etc. */
export type BuiltinAIProvider = "cloud" | "local" | "openrouter" | "nvidia";

/** Any provider ID — built-in or custom (custom-*). Use this for runtime values. */
export type AIProvider = BuiltinAIProvider | `custom-${string}` | string;
export type AITriggerMode = "auto" | "manual";

export type ThemeId =
  | "dark" | "light"
  | "one-dark" | "nord" | "dracula"
  | "catppuccin" | "tokyo-night" | "rose-pine"
  | "gruvbox" | "solarized-dark" | "github-dark"
  | "monokai" | "kanagawa"
  | "github-light" | "paper" | "catppuccin-latte" | "everforest" | "graphite" | "midnight" | "ivory";

export interface TerminalAnsiColors {
  black: string; red: string; green: string; yellow: string;
  blue: string; magenta: string; cyan: string; white: string;
  brightBlack: string; brightRed: string; brightGreen: string; brightYellow: string;
  brightBlue: string; brightMagenta: string; brightCyan: string; brightWhite: string;
}

export interface Theme {
  id: ThemeId;
  label: string;
  mode: "dark" | "light";
  colors: {
    bg: string;
    bgSecondary: string;
    bgTertiary: string;
    border: string;
    text: string;
    textMuted: string;
    primary: string;
    primaryHover: string;
    onPrimary: string;
    accent: string;
    success: string;
    warning: string;
    danger: string;
    editorBg: string;
    editorText: string;
  };
  ansi: TerminalAnsiColors;
}

export interface Tab {
  id: string;
  kind: TabKind;           // "note" (default), "whiteboard", "settings" or "files" (a server's remote files)
  title: string;
  filePath?: string;
  content: string;
  isDirty: boolean;
  cursorPosition: { line: number; column: number };
  scrollPosition: number;
  editorMode: EditorMode;
  createdAt: number;
  updatedAt: number;
  linkedNoteId?: string;   // whiteboard tab → the note it is linked to
  isPinned: boolean;       // pinned tabs can't be closed and stick to the left
  /** Explicit Monaco language for unsaved tabs (e.g. AI-generated code snippets).
   *  When set, it overrides the language guessed from filePath. */
  language?: string;
  /** Pasted-image attachments. Key = relative path used in markdown (e.g. "assets/img-1.png");
   *  value = absolute fs path (temp folder for unsaved notes, <note-dir>/<rel> for saved). */
  attachments?: Record<string, string>;
  /** Secure Vault: this `.nqv` tab is locked — `content` is empty and the
   *  editor shows the unlock screen instead. Never persisted as unlocked. */
  vaultLocked?: boolean;
  /** Secure Vault: original file type of a `.nqv` note (e.g. "md"). Drives
   *  language / markdown mode, since the `.nqv` extension carries no type. */
  vaultExt?: string;
  /** Secure Vault: a reusable "preview" tab (italic title, VS Code style) opened by a single click in
   *  the vault sidebar. The next single click replaces it unless it was edited, double-clicked or pinned. */
  isPreview?: boolean;
  /** A vault item the user hasn't saved yet (lib/newItem): `blank` is how it started, `stored` what this tab last
   *  wrote to the vault, `files` the attachments this tab added. It lives only while the tab stays unlocked: it is
   *  never persisted and a lock drops it, after which the item counts as saved and is never removed by closing. */
  newItem?: { blank: string; stored: string; files: string[] };
  /** App-generated read-only page (e.g. "What's New"): nothing worth saving, so closing it never asks. */
  transient?: boolean;
  /** `files` tab: which saved SSH entry it browses and how it signs in (no secrets; the backend reads them). Never persisted. */
  remote?: { path: string; auth: "key" | "password" };
}

export interface SessionData {
  tabs: Tab[];
  activeTabId: string | null;
  themeId: ThemeId;
  savedAt: number;
}
