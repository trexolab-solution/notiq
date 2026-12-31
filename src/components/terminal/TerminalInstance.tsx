import { recentCommands } from "../../lib/terminalHistory";
import {
  useEffect, useLayoutEffect, useRef, useCallback, forwardRef, useImperativeHandle, useState,
} from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useAppStore } from "../../store";
import { toast } from "../../lib/toast";
import { snippetInput } from "../../lib/snippets";
import { THEMES } from "../../lib/themes";
import type { ThemeId } from "../../types";
import { ContextMenu } from "../ui/ContextMenu";
import { buildTerminalMenu } from "../../lib/contextMenu/items";
import type { SshTarget } from "../../lib/sshConnect";
import { LockCurtain } from "../vault/LockCurtain";
import { isVaultCurtained, useVaultLocked, useVaultStore, VAULT_SESSIONS_ENDED_EVENT } from "../../store/vaultStore";
import { unlockFromCurtain } from "../../lib/unlockFromCurtain";
import { HostKeyDialog } from "./HostKeyDialog";
import type { UnknownHost } from "../../lib/sftp";

export interface InstanceHandle {
  fit():   void;
  focus(): void;
  /** Types a saved command: `run` enters every line; otherwise it is pasted at the prompt (bracketed when the shell asks). */
  commands(): string[];
  send(command: string, run: boolean): void;
}

interface Props {
  sessionId:   number;
  isActive:    boolean;
  isOpen:      boolean;
  onShellName: (id: number, name: string) => void;
  onExit:      (id: number) => void;
  onFocus?:    (id: number) => void;
  /** Open an SSH session to a saved vault entry instead of the local shell (also used when restarting). */
  ssh?:        SshTarget;
  /** Typed once the new session has settled at its first prompt (a command from a note or a snippet). */
  initialInput?: { command: string; run: boolean };
}

interface TermCtxMenuState {
  x: number;
  y: number;
}

export const TerminalInstance = forwardRef<InstanceHandle, Props>(
  function TerminalInstance({ sessionId, isActive, isOpen, onShellName, onExit, onFocus, ssh, initialInput }, ref) {
    const themeId             = useAppStore((s) => s.themeId);
    const terminalFontSize    = useAppStore((s) => s.terminalFontSize);
    const terminalCursorStyle = useAppStore((s) => s.terminalCursorStyle);
    const terminalCursorBlink = useAppStore((s) => s.terminalCursorBlink);
    const terminalScrollback  = useAppStore((s) => s.terminalScrollback);

    const containerRef   = useRef<HTMLDivElement>(null);
    const termRef        = useRef<Terminal | null>(null);
    const fitAddonRef    = useRef<FitAddon | null>(null);
    const shellExitedRef = useRef(false);
    /** The vault was swapped under this SSH session: nothing more of it is shown, until the pane starts a new one. */
    const wipedRef       = useRef(false);
    const onFocusRef     = useRef<((id: number) => void) | undefined>(onFocus);
    onFocusRef.current   = onFocus;
    const sshRef         = useRef(ssh);
    const initialRef     = useRef(initialInput);
    sshRef.current       = ssh;

    const [ctxMenu, setCtxMenu] = useState<TermCtxMenuState | null>(null);
    /** The server's key differs from the saved one and the terminal is asking what to do. */
    const [changedKey, setChangedKey] = useState<UnknownHost | null>(null);

    // An SSH session goes behind the curtain while the vault is locked; a local shell has nothing to do with it.
    // The terminal itself stays as it is: output keeps arriving and its answers to the server keep being sent.
    const vaultLocked = useVaultLocked();
    const curtained   = !!ssh && vaultLocked;
    useEffect(() => { if (curtained) setCtxMenu(null); }, [curtained]);
    /** For handlers registered once, and for anything that had to wait: is this SSH pane locked right now? */
    const blockedNow = useCallback(() => !!sshRef.current && isVaultCurtained(useVaultStore.getState()), []);

    // ── Restart (stable — only refs + prop primitives as deps) ────────────
    const handleRestart = useCallback(async () => {
      shellExitedRef.current = false;
      wipedRef.current = false;
      await invoke("terminal_kill", { id: sessionId }).catch(console.error);
      termRef.current?.reset();
      const t = termRef.current;
      if (!t) return;
      const name = await invoke<string>("terminal_create", {
        id: sessionId, cols: t.cols, rows: t.rows,
        sshPath: sshRef.current?.path, sshAuth: sshRef.current?.auth,
      }).catch((e) => { t.writeln(`

[31m${String(e)}[0m`); shellExitedRef.current = true; return ""; });
      if (name) onShellName(sessionId, name);
      t.focus();
    }, [sessionId, onShellName]);

    useImperativeHandle(ref, () => ({
      fit()   { fitAddonRef.current?.fit();  },
      focus() { termRef.current?.focus();    },
      commands() {
        const b = termRef.current?.buffer.active;
        if (!b || b.type !== "normal" || blockedNow() || wipedRef.current) return [];
        const lines: string[] = [];
        for (let i = Math.max(0,b.length-3000); i < b.baseY+b.cursorY; i++) {
          const line = b.getLine(i);
          if (line && !line.isWrapped && !b.getLine(i+1)?.isWrapped) lines.push(line.translateToString(true));
        }
        return recentCommands(lines);
      },
      send(command, run) {
        if (blockedNow() || wipedRef.current) return;
        const t = termRef.current;
        if (!t) return;
        if (run) invoke("terminal_write", { id: sessionId, data: snippetInput(command, true) }).catch(console.error);
        else t.paste(snippetInput(command, false));
        t.focus();
      },
    }));

    // Focus when this session becomes active
    // Fit before the browser paints: the pane has just changed from display:none, and fitting a frame later
    // would show it for one frame at its old size.
    useLayoutEffect(() => {
      if (isActive && isOpen) {
        fitAddonRef.current?.fit();
        termRef.current?.focus();
      }
    }, [isActive, isOpen]);

    // ── Mount xterm once ──────────────────────────────────────────────────
    useEffect(() => {
      if (!containerRef.current) return;

      const store = useAppStore.getState();
      const currentTheme = THEMES[store.themeId as ThemeId] ?? THEMES.dark;
      const term = new Terminal({
        fontFamily:      '"Cascadia Code", "Cascadia Mono", "JetBrains Mono", "Fira Code", Consolas, "Courier New", monospace',
        fontSize:        store.terminalFontSize,
        lineHeight:      1.0,
        cursorBlink:     store.terminalCursorBlink,
        cursorStyle:     store.terminalCursorStyle,
        scrollback:      store.terminalScrollback,
        tabStopWidth:    4,
        macOptionIsMeta: true,
        theme: {
          background:          currentTheme.colors.editorBg,
          foreground:          currentTheme.colors.editorText,
          cursor:              currentTheme.colors.primary,
          cursorAccent:        currentTheme.colors.editorBg,
          selectionBackground: "rgba(38,79,120,0.5)",
          ...currentTheme.ansi,
        },
      });

      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(containerRef.current);
      // GPU renderer (what VS Code uses): far faster and smoother than the DOM renderer. If the GPU context is
      // lost, or WebGL is unavailable, xterm falls back to the DOM renderer on its own.
      let webgl: WebglAddon | undefined;
      try {
        webgl = new WebglAddon();
        webgl.onContextLoss(() => { webgl?.dispose(); webgl = undefined; });
        term.loadAddon(webgl);
      } catch { webgl = undefined; }
      fitAddon.fit();

      termRef.current     = term;
      fitAddonRef.current = fitAddon;

      // ── Stream PTY output (filtered by session ID) ─────────────────────
      let cancelled = false;
      let lastDataAt = 0;
      let unlistenData: (() => void) | undefined;
      let unlistenExit: (() => void) | undefined;

      const dataReady = listen<{ id: number; data: string }>("terminal-data", (ev) => {
        if (ev.payload.id === sessionId && !wipedRef.current) { lastDataAt = Date.now(); termRef.current?.write(ev.payload.data); }
      }).then((fn) => { if (cancelled) fn(); else unlistenData = fn; });

      let unlistenKey: (() => void) | undefined;
      if (sshRef.current) {
        void listen<{ id: number; host: UnknownHost }>("terminal-hostkey", (ev) => {
          if (ev.payload.id === sessionId) setChangedKey(ev.payload.host);
        }).then((fn) => { if (cancelled) fn(); else unlistenKey = fn; });
      }

      // ── Shell exit notification ────────────────────────────────────────
      const exitReady = listen<{ id: number }>("terminal-exit", (ev) => {
        if (ev.payload.id !== sessionId) return;
        shellExitedRef.current = true;
        setChangedKey(null);
        if (wipedRef.current) return; // the notice already on screen says why
        termRef.current?.writeln(
          "\r\n\x1b[2m[Process exited — press any key to restart]\x1b[0m",
        );
        onExit(sessionId);
      }).then((fn) => { if (cancelled) fn(); else unlistenExit = fn; });

      // ── The vault was swapped: what this SSH session showed goes, scrollback included ──
      let unlistenEnded: (() => void) | undefined;
      if (sshRef.current) {
        void listen(VAULT_SESSIONS_ENDED_EVENT, () => {
          wipedRef.current = true;
          shellExitedRef.current = true;
          // Queued: output already handed to xterm is still waiting to be drawn, and would appear after a plain reset.
          term.write("", () => {
            term.reset();
            term.writeln("\x1b[2m[Session closed because the vault changed. Press any key to connect again]\x1b[0m");
          });
        }).then((fn) => { if (cancelled) fn(); else unlistenEnded = fn; });
      }

      // ── Spawn PTY for this session, once output is being listened to ───
      // ConPTY opens by asking for the cursor position (ESC[6n) and holds the
      // shell until xterm answers; if that first output were emitted before the
      // listener existed, the terminal would stay blank forever.
      void Promise.all([dataReady, exitReady]).then(() => {
        if (cancelled) return;
        invoke<string>("terminal_create", {
          id: sessionId, cols: term.cols, rows: term.rows,
          sshPath: sshRef.current?.path, sshAuth: sshRef.current?.auth,
        }).then((name) => {
          if (name) onShellName(sessionId, name);
          // A command to type once the shell (or the server's login) has drawn its prompt and gone quiet.
          const first = initialRef.current;
          initialRef.current = undefined;
          if (!first) return;
          const started = Date.now();
          const wait = setInterval(() => {
            if (cancelled || shellExitedRef.current) { clearInterval(wait); return; }
            const now = Date.now();
            if (lastDataAt && now - lastDataAt > 400) {
              clearInterval(wait);
              if (first.run) invoke("terminal_write", { id: sessionId, data: snippetInput(first.command, true) }).catch(console.error);
              else termRef.current?.paste(snippetInput(first.command, false));
            } else if (now - started > 20_000) clearInterval(wait);
          }, 100);
        })
          .catch((e) => {
            console.error(e);
            term.writeln(`[31m${String(e)}[0m`);
            shellExitedRef.current = true; // any key retries
          });
      });

      // ── Input → PTY (auto-restart on any key after exit) ──────────────
      // Input typed or pasted within the same tick goes to the shell as one call, not one IPC round-trip each.
      let inputBuf = "";
      const flushInput = () => {
        const data = inputBuf;
        inputBuf = "";
        if (data) invoke("terminal_write", { id: sessionId, data }).catch(console.error);
      };
      term.onData((data) => {
        // Answering by typing closes the dialog too.
        if (data.includes("\r")) setChangedKey(null);
        if (shellExitedRef.current) { inputBuf = ""; handleRestart(); return; }
        if (!inputBuf) queueMicrotask(flushInput);
        inputBuf += data;
      });

      // ── Sync PTY dimensions on resize ─────────────────────────────────
      term.onResize(({ cols: c, rows: r }) => {
        invoke("terminal_resize", { id: sessionId, cols: c, rows: r }).catch(console.error);
      });

      // ── Notify parent when this terminal gains focus (used for active pane) ──
      term.textarea?.addEventListener("focus", () => {
        onFocusRef.current?.(sessionId);
      });

      // ── Native-style clipboard keys ────────────────────────────────────
      // Paste goes through term.paste(): it honours bracketed-paste mode (so
      // TUIs like Claude Code receive a multi-line paste as ONE paste instead
      // of typed lines that submit on every newline) and normalises newlines.
      // preventDefault() stops the browser's own paste from also firing.
      const doPaste = () => {
        readText()
          .then((txt) => {
            if (blockedNow()) return;
            if (txt) term.paste(txt);
            else invoke("terminal_write", { id: sessionId, data: "\x16" }).catch(console.error); // let the app handle e.g. image paste
          })
          .catch(() => { toast.warning("Couldn't paste from the clipboard.", { id: "terminal-paste-failed" }); });
      };
      const doCopy = () => {
        writeText(term.getSelection()).catch(() => { toast.warning("Couldn't copy to the clipboard.", { id: "terminal-copy-failed" }); });
      };
      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== "keydown") return true;
        const k = ev.key.toLowerCase();
        // Ctrl+V / Ctrl+Shift+V / Shift+Insert → paste
        if ((ev.ctrlKey && k === "v") || (ev.shiftKey && !ev.ctrlKey && ev.key === "Insert")) {
          ev.preventDefault();
          doPaste();
          return false;
        }
        // Ctrl+C copies when text is selected (otherwise it is a normal interrupt);
        // Ctrl+Shift+C / Ctrl+Insert always copy.
        if (ev.ctrlKey && (k === "c" || ev.key === "Insert") && (ev.shiftKey || ev.key === "Insert" || term.hasSelection())) {
          if (term.hasSelection()) { ev.preventDefault(); doCopy(); }
          return false;
        }
        return true;
      });

      // ── OSC 52: apps (Claude Code, tmux, vim…) copy to the clipboard themselves ──
      // Full-screen apps grab the mouse and do their own selection, then send
      // ESC ] 52 ; c ; <base64> BEL. Native terminals write that to the system
      // clipboard; xterm ignores it unless handled. Read requests ("?") are
      // refused so a program can never read the clipboard back.
      term.parser.registerOscHandler(52, (data) => {
        const b64 = data.slice(data.indexOf(";") + 1);
        if (!b64 || b64 === "?" || b64.length > 2_000_000 || blockedNow()) return true;
        try {
          const bin = atob(b64);
          const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
          void writeText(new TextDecoder().decode(bytes)).catch(() => { toast.warning("Couldn't copy to the clipboard.", { id: "terminal-copy-failed" }); });
        } catch { /* malformed base64: ignore */ }
        return true;
      });

      // ── Re-fit when container resizes ─────────────────────────────────
      // One fit per frame: follows a drag smoothly without refitting several times within a frame.
      let fitFrame = 0;
      const observer = new ResizeObserver(() => {
        if (containerRef.current && containerRef.current.offsetHeight > 10) {
          cancelAnimationFrame(fitFrame);
          fitFrame = requestAnimationFrame(() => fitAddonRef.current?.fit());
        }
      });
      observer.observe(containerRef.current);

      return () => {
        cancelled = true;
        unlistenData?.();
        unlistenExit?.();
        unlistenKey?.();
        unlistenEnded?.();
        observer.disconnect();
        cancelAnimationFrame(fitFrame);
        webgl?.dispose();
        term.dispose();
        termRef.current     = null;
        fitAddonRef.current = null;
      };
    }, []); // Init-once: PTY setup uses refs for all mutable state

    // ── Sync theme colors when theme changes ──────────────────────────────
    useEffect(() => {
      const t = termRef.current;
      if (!t) return;
      const theme = THEMES[themeId as ThemeId] ?? THEMES.dark;
      t.options.theme = {
        background:          theme.colors.editorBg,
        foreground:          theme.colors.editorText,
        cursor:              theme.colors.primary,
        cursorAccent:        theme.colors.editorBg,
        selectionBackground: "rgba(38,79,120,0.5)",
        ...theme.ansi,
      };
    }, [themeId]);

    // ── Sync settings at runtime when they change ─────────────────────────
    useEffect(() => {
      const t = termRef.current;
      if (!t) return;
      t.options.fontSize    = terminalFontSize;
      t.options.cursorStyle = terminalCursorStyle;
      t.options.cursorBlink = terminalCursorBlink;
      t.options.scrollback  = terminalScrollback;
      fitAddonRef.current?.fit();
    }, [terminalFontSize, terminalCursorStyle, terminalCursorBlink, terminalScrollback]);

    // ── Right-click: show context menu ──────────────────────────────────────
    // Native behaviour: right-click copies the selection, or pastes when nothing
    // is selected. Shift+right-click opens the menu.
    const handleContextMenu = useCallback((e: React.MouseEvent) => {
      e.preventDefault();
      const t = termRef.current;
      if (!e.shiftKey && t) {
        if (t.hasSelection()) {
          void writeText(t.getSelection()).catch(() => { toast.warning("Couldn't copy to the clipboard.", { id: "terminal-copy-failed" }); });
          t.clearSelection();
        } else {
          void readText().then((txt) => { if (txt && !blockedNow()) t.paste(txt); }).catch(() => { toast.warning("Couldn't paste from the clipboard.", { id: "terminal-paste-failed" }); });
        }
        t.focus();
        return;
      }
      setCtxMenu({ x: e.clientX, y: e.clientY });
    }, []);

    // ── Terminal context menu actions ────────────────────────────────────────
    const handleCopy = useCallback(async () => {
      const t = termRef.current;
      if (!t) return;
      if (t.hasSelection()) {
        await writeText(t.getSelection()).catch(() => { toast.warning("Couldn't copy to the clipboard.", { id: "terminal-copy-failed" }); });
        t.clearSelection();
      }
      t.focus();
    }, []);

    const handlePaste = useCallback(async () => {
      const text = await readText().catch(() => { toast.warning("Couldn't paste from the clipboard.", { id: "terminal-paste-failed" }); return ""; });
      if (text && !blockedNow()) termRef.current?.paste(text);
      termRef.current?.focus();
    }, [sessionId]);

    const handleSelectAll = useCallback(() => {
      termRef.current?.selectAll();
      termRef.current?.focus();
    }, []);

    const handleClear = useCallback(() => {
      termRef.current?.clear();
      termRef.current?.focus();
    }, []);

    const hasSelection = termRef.current?.hasSelection() ?? false;

    const ctxMenuItems = buildTerminalMenu(
      { hasSelection },
      { copy: handleCopy, paste: handlePaste, selectAll: handleSelectAll, clear: handleClear },
    );

    const view = (
      <>
        <div
          className="terminal-xterm-wrap"
          ref={containerRef}
          onContextMenu={handleContextMenu}
        />
        {ctxMenu && !curtained && (
          <ContextMenu
            x={ctxMenu.x}
            y={ctxMenu.y}
            items={ctxMenuItems}
            onClose={() => { setCtxMenu(null); termRef.current?.focus(); }}
          />
        )}
      </>
    );

    return (
      <div
        className="terminal-instance"
        style={{ display: isActive ? "flex" : "none" }}
      >
        {changedKey && isActive && !curtained && (
          <HostKeyDialog
            host={changedKey}
            onAnswer={(replace) => {
              setChangedKey(null);
              invoke("terminal_write", { id: sessionId, data: replace ? "yes\r" : "no\r" }).catch(console.error);
              termRef.current?.focus();
            }}
          />
        )}
        {/* `ssh` never changes for a pane, so the terminal is never re-created by this choice. */}
        {ssh
          ? <LockCurtain locked={curtained} note="Your SSH session is still running." onUnlock={() => void unlockFromCurtain()}>{view}</LockCurtain>
          : view}
      </div>
    );
  },
);
