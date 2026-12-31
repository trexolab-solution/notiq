import { recordPanes, restoreEvent, takeLayout } from "../../lib/workspaceRestore";
import { Dialog, DialogBody } from "../ui/Dialog";
import { useVaultLocked } from "../../store/vaultStore";
import { History } from "lucide-react";
import {
  Fragment, useState, useRef, useCallback, useEffect,
  forwardRef, useImperativeHandle,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  PanelBottom, PanelRight, Plus, ScrollText, Server, SplitSquareHorizontal, SplitSquareVertical, X,
} from "lucide-react";
import { Tooltip } from "../ui/Tooltip";
import { TerminalInstance, type InstanceHandle } from "./TerminalInstance";
import { SshConnectDialog } from "./SshConnectDialog";
import { SnippetsMenu } from "./SnippetsMenu";
import { onTerminalInput, takePendingTerminalInput, type TerminalInput } from "../../lib/sshLinks";
import { onSshRequest, takePendingSsh } from "../../lib/sshTerminalRequest";
import type { SshTarget } from "../../lib/sshConnect";
import type { TerminalLayout } from "../../types";
import "@xterm/xterm/css/xterm.css";

export interface TerminalPanelHandle {
  fit():            void;
  focus():          void;
  newSession():     void;
  closeActivePane(): void;
}

interface Pane {
  id:    number;
  title: string;
  size:  number;   // proportion of the tab (sums to 1.0 across panes in a tab)
  ssh?:  SshTarget; // set when this pane is an SSH session to a vault entry
  initial?: TerminalInput; // typed once the new session is ready
}

interface TabGroup {
  id:           number;
  panes:        Pane[];
  activePaneId: number;
}

interface Props {
  isOpen:        boolean;
  onClose:       () => void;
  layout:        TerminalLayout;
  onToggleLayout: () => void;
}

const MIN_PANE_RATIO = 0.1;

export const TerminalPanel = forwardRef<TerminalPanelHandle, Props>(
  function TerminalPanel({ isOpen, onClose, layout, onToggleLayout }, ref) {
    const [tabs,        setTabs]        = useState<TabGroup[]>([]);
    const [activeTabId, setActiveTabId] = useState<number | null>(null);
    const [history, showHistory] = useState<string[] | null>(null);
    const [query, search] = useState("");
    const locked = useVaultLocked();
    useEffect(() => { showHistory(null); search(""); }, [locked, activeTabId, isOpen]);
    const [sshPicker, setSshPicker] = useState(false);
    const [snippetsOpen, setSnippetsOpen] = useState(false);
    const nextIdRef    = useRef(1);
    const instanceRefs = useRef<Map<number, InstanceHandle>>(new Map());
    const bodyRef      = useRef<HTMLDivElement>(null);

    const activeTab = activeTabId !== null ? tabs.find((t) => t.id === activeTabId) ?? null : null;
    const activePane = activeTab ? activeTab.panes.find((p) => p.id === activeTab.activePaneId) ?? activeTab.panes[0] ?? null : null;

    useEffect(() => {
      recordPanes(tabs.map(t => ({active:t.panes.findIndex(p=>p.id===t.activePaneId),
        panes:t.panes.map(({size,ssh})=>({size,ssh:ssh && {path:ssh.path,auth:ssh.auth,title:ssh.title}}))
      })),tabs.findIndex(t=>t.id===activeTabId));
    },[tabs,activeTabId]);
    const restore = useCallback(() => {
      const saved = takeLayout();
      if (!saved?.groups.length) return false;
      const groups = saved.groups.map(g=>{
        const panes=g.panes.map(p=>({...p,id:nextIdRef.current++,title:p.ssh?.title || "Shell"}));
        return {id:nextIdRef.current++,panes,activePaneId:(panes[g.active] ?? panes[0]).id};
      });
      setTabs(prev=>[...prev,...groups]);
      setActiveTabId((groups[saved.active] ?? groups[0]).id);
      return true;
    },[]);
    useEffect(()=>{
      // Let the shell container consume sizing before taking the pending panes.
      const onRestore=()=>queueMicrotask(restore);
      window.addEventListener(restoreEvent,onRestore);
      return ()=>window.removeEventListener(restoreEvent,onRestore);
    },[restore]);
    // Split direction is perpendicular to the main terminal layout.
    // Horizontal panel (bottom) → split panes side-by-side (row).
    // Vertical panel (right)   → split panes top/bottom (column).
    const splitDir = layout === "horizontal" ? "row" : "column";

    // ── Tab/pane creation ──────────────────────────────────────────────────
    const handleNewTab = useCallback(() => {
      const paneId = nextIdRef.current++;
      const tabId  = nextIdRef.current++;
      setTabs((prev) => [
        ...prev,
        { id: tabId, panes: [{ id: paneId, title: "Shell", size: 1 }], activePaneId: paneId },
      ]);
      setActiveTabId(tabId);
    }, []);

    const handleNewSshTab = useCallback((ssh: SshTarget) => {
      setSshPicker(false);
      const paneId = nextIdRef.current++;
      const tabId  = nextIdRef.current++;
      setTabs((prev) => [
        ...prev,
        { id: tabId, panes: [{ id: paneId, title: ssh.title, size: 1, ssh }], activePaneId: paneId },
      ]);
      setActiveTabId(tabId);
    }, []);

    const handleSplit = useCallback(() => {
      if (activeTabId === null) return;
      const paneId = nextIdRef.current++;
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== activeTabId) return t;
          const n = t.panes.length + 1;
          // Equal redistribution after split keeps things predictable.
          const equalSize = 1 / n;
          return {
            ...t,
            panes: [...t.panes.map((p) => ({ ...p, size: equalSize })),
                    { id: paneId, title: "Shell", size: equalSize }],
            activePaneId: paneId,
          };
        }),
      );
    }, [activeTabId]);

    // ── Pane lifecycle ─────────────────────────────────────────────────────
    const handleShellName = useCallback((paneId: number, name: string) => {
      setTabs((prev) =>
        prev.map((t) => ({
          ...t,
          panes: t.panes.map((p) => (p.id === paneId ? { ...p, title: name } : p)),
        })),
      );
    }, []);

    const handlePaneFocus = useCallback((paneId: number) => {
      setTabs((prev) =>
        prev.map((t) =>
          t.panes.some((p) => p.id === paneId) ? { ...t, activePaneId: paneId } : t,
        ),
      );
    }, []);

    /** Close a single pane. If it's the last one in its tab, close the tab. */
    const handleClosePane = useCallback((paneId: number, e?: React.MouseEvent) => {
      e?.stopPropagation();
      invoke("terminal_kill", { id: paneId }).catch(console.error);
      instanceRefs.current.delete(paneId);
      setTabs((prev) => {
        const next: TabGroup[] = [];
        let closedTabId: number | null = null;
        for (const t of prev) {
          const remaining = t.panes.filter((p) => p.id !== paneId);
          if (remaining.length === t.panes.length) { next.push(t); continue; }
          if (remaining.length === 0) { closedTabId = t.id; continue; }
          // Redistribute the closed pane's size proportionally across remaining panes.
          const total = remaining.reduce((s, p) => s + p.size, 0);
          const rebalanced = remaining.map((p) => ({ ...p, size: p.size / total }));
          const newActive = t.activePaneId === paneId ? rebalanced[rebalanced.length - 1].id : t.activePaneId;
          next.push({ ...t, panes: rebalanced, activePaneId: newActive });
        }
        if (next.length === 0) onClose();
        else if (closedTabId !== null) {
          setActiveTabId((cur) => (cur === closedTabId ? next[next.length - 1].id : cur));
        }
        return next;
      });
    }, [onClose]);

    /** Close an entire tab — kills every pane in it. */
    const handleCloseTab = useCallback((tabId: number, e?: React.MouseEvent) => {
      e?.stopPropagation();
      const tab = tabs.find((t) => t.id === tabId);
      if (!tab) return;
      for (const p of tab.panes) {
        invoke("terminal_kill", { id: p.id }).catch(console.error);
        instanceRefs.current.delete(p.id);
      }
      setTabs((prev) => {
        const next = prev.filter((t) => t.id !== tabId);
        if (next.length === 0) onClose();
        else setActiveTabId((cur) => (cur === tabId ? next[next.length - 1].id : cur));
        return next;
      });
    }, [tabs, onClose]);

    // ── Pane resize (drag the inter-pane handle) ──────────────────────────
    const handlePaneResize = useCallback((tabId: number, leftIdx: number, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const body = bodyRef.current;
      if (!body) return;
      const total = splitDir === "row" ? body.clientWidth : body.clientHeight;
      if (total <= 0) return;

      const startCoord = splitDir === "row" ? e.clientX : e.clientY;
      // Snapshot current sizes for the affected tab.
      const tab = tabs.find((t) => t.id === tabId);
      if (!tab) return;
      const startLeft  = tab.panes[leftIdx].size;
      const startRight = tab.panes[leftIdx + 1].size;

      const onMove = (ev: MouseEvent) => {
        const cur = splitDir === "row" ? ev.clientX : ev.clientY;
        const deltaPx = cur - startCoord;
        const deltaRatio = deltaPx / total;
        let newLeft  = startLeft  + deltaRatio;
        let newRight = startRight - deltaRatio;
        if (newLeft  < MIN_PANE_RATIO) { newRight -= MIN_PANE_RATIO - newLeft;  newLeft  = MIN_PANE_RATIO; }
        if (newRight < MIN_PANE_RATIO) { newLeft  -= MIN_PANE_RATIO - newRight; newRight = MIN_PANE_RATIO; }
        setTabs((prev) =>
          prev.map((t) => {
            if (t.id !== tabId) return t;
            const panes = t.panes.map((p, i) => {
              if (i === leftIdx)     return { ...p, size: newLeft  };
              if (i === leftIdx + 1) return { ...p, size: newRight };
              return p;
            });
            return { ...t, panes };
          }),
        );
      };
      const onUp = () => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        // Re-fit each xterm instance after the drag settles so columns/rows match new pixel size.
        requestAnimationFrame(() => {
          for (const handle of instanceRefs.current.values()) handle.fit();
        });
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    }, [tabs, splitDir]);

    // ── Expose imperative handle to parent ─────────────────────────────────
    useImperativeHandle(ref, () => ({
      fit() {
        for (const handle of instanceRefs.current.values()) handle.fit();
      },
      focus() {
        if (!activeTab) return;
        instanceRefs.current.get(activeTab.activePaneId)?.focus();
      },
      newSession: handleNewTab,
      closeActivePane() {
        if (activeTab) handleClosePane(activeTab.activePaneId);
      },
    }), [activeTab, handleNewTab, handleClosePane]);

    // First-open: create initial tab with one pane.
    // A saved-server request that opened the panel replaces the default local shell.
    // Once per empty panel: the development build runs effects twice, and a second run would add a local shell
    // next to the server's tab and take the focus from it.
    const startedRef = useRef(false);
    useEffect(() => {
      if (tabs.length > 0) { startedRef.current = false; return; }
      if (!isOpen || startedRef.current) return;
      startedRef.current = true;
      if (restore()) return;
      const early = takePendingSsh();
      const input = early ? null : takePendingTerminalInput(); // a command from a note: typed into the new shell
      if (early) handleNewSshTab(early);
      else if (input) {
        const paneId = nextIdRef.current++;
        const tabId  = nextIdRef.current++;
        setTabs([{ id: tabId, panes: [{ id: paneId, title: "Shell", size: 1, initial: input }], activePaneId: paneId }]);
        setActiveTabId(tabId);
      } else handleNewTab();
    }, [isOpen, tabs.length, handleNewTab, handleNewSshTab]);

    // "Open in terminal" from a saved SSH entry while the panel exists.
    useEffect(() => onSshRequest((target) => { takePendingSsh(); handleNewSshTab(target); }), [handleNewSshTab]);

    // A command from a note: typed into the active pane, or into a new shell when there is none.
    const activePaneRef = useRef(activePane);
    activePaneRef.current = activePane;
    const deliverInput = useCallback((input: TerminalInput) => {
      const pane = activePaneRef.current;
      const handle = pane ? instanceRefs.current.get(pane.id) : undefined;
      if (handle) { handle.send(input.command, input.run); return; }
      const paneId = nextIdRef.current++;
      const tabId  = nextIdRef.current++;
      setTabs((prev) => [...prev, { id: tabId, panes: [{ id: paneId, title: "Shell", size: 1, initial: input }], activePaneId: paneId }]);
      setActiveTabId(tabId);
    }, []);
    useEffect(() => onTerminalInput(() => {
      if (!activePaneRef.current) return; // no session yet: the first-open above takes it
      const p = takePendingTerminalInput();
      if (p) deliverInput(p);
    }), [deliverInput]);

    // Re-fit + focus when active tab or layout changes.
    useEffect(() => {
      if (!activeTab || !isOpen) return;
      requestAnimationFrame(() => {
        for (const p of activeTab.panes) instanceRefs.current.get(p.id)?.fit();
        instanceRefs.current.get(activeTab.activePaneId)?.focus();
      });
    }, [activeTab, isOpen, layout]);

    return (
      <div className="terminal-panel" style={{ position: "relative" }}>

        {/* ── Header: tabs + split / new / close ─────────────────────────── */}
        <div className="terminal-header">

          <div className="terminal-tabs">
            {tabs.map((t) => {
              const titlePane = t.panes.find((p) => p.id === t.activePaneId) ?? t.panes[0];
              const title = t.panes.length > 1
                ? `${titlePane.title} (${t.panes.length})`
                : titlePane.title;
              return (
                <button
                  key={t.id}
                  className={`terminal-tab${t.id === activeTabId ? " is-active" : ""}`}
                  onClick={() => setActiveTabId(t.id)}
                >
                  <span className="terminal-tab-title">{title}</span>
                  <span
                    className="terminal-tab-close"
                    role="button"
                    tabIndex={-1}
                    onClick={(e) => handleCloseTab(t.id, e)}
                  >
                    <X size={10} />
                  </span>
                </button>
              );
            })}
          </div>

          <div className="terminal-header-actions">
            <Tooltip content="Split Terminal">
              <button className="terminal-icon-btn" onClick={handleSplit} aria-label="Split Terminal">
                {splitDir === "row"
                  ? <SplitSquareHorizontal size={15} aria-hidden="true" />
                  : <SplitSquareVertical   size={15} aria-hidden="true" />}
              </button>
            </Tooltip>
            <Tooltip
              content={layout === "horizontal" ? "Move to right" : "Move to bottom"}
              shortcut="Ctrl+Shift+\"
            >
              <button className="terminal-icon-btn" onClick={onToggleLayout} aria-label={layout === "horizontal" ? "Move to right" : "Move to bottom"}>
                {layout === "horizontal"
                  ? <PanelRight  size={15} aria-hidden="true" />
                  : <PanelBottom size={15} aria-hidden="true" />}
              </button>
            </Tooltip>
            <span className="terminal-action-divider" aria-hidden />
            <Tooltip content="Search commands in this pane">
              <button className="terminal-icon-btn" aria-label="Command history" disabled={!activePane || (locked && !!activePane.ssh)}
                onClick={() => { search(""); showHistory(instanceRefs.current.get(activePane!.id)?.commands() ?? []); }}><History size={15}/></button>
            </Tooltip>
            <Tooltip content="Snippets: saved commands">
              <button className="terminal-icon-btn" onClick={() => setSnippetsOpen((v) => !v)} aria-label="Snippets" aria-expanded={snippetsOpen} data-snippets-toggle=""
                      disabled={!activeTab}>
                <ScrollText size={15} aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip content="Connect to a saved server (SSH)">
              <button className="terminal-icon-btn" onClick={() => setSshPicker(true)} aria-label="Connect to a saved server">
                <Server size={15} />
              </button>
            </Tooltip>
            <Tooltip content="New Terminal" shortcut="Ctrl+Shift+`">
              <button className="terminal-icon-btn" onClick={handleNewTab} aria-label="New Terminal">
                <Plus size={15} aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip content="Close panel" shortcut="Ctrl+`">
              <button className="terminal-icon-btn" onClick={onClose} aria-label="Close panel">
                <X size={15} aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* ── Body: panes of the active tab side-by-side ─────────────────── */}
        <div className="terminal-body" ref={bodyRef}>
          {tabs.map((t) => (
            <div
              key={t.id}
              className={`terminal-panes split-${splitDir}`}
              style={{ display: t.id === activeTabId ? "flex" : "none" }}
            >
              {t.panes.map((p, idx) => (
                <Fragment key={p.id}>
                  <div
                    className={`terminal-pane${
                      t.panes.length > 1 && p.id === t.activePaneId ? " is-active-pane" : ""
                    }`}
                    style={{ flex: `${p.size} ${p.size} 0` }}
                    onMouseDown={() => handlePaneFocus(p.id)}
                  >
                    <TerminalInstance
                      ref={(handle) => {
                        if (handle) instanceRefs.current.set(p.id, handle);
                        else        instanceRefs.current.delete(p.id);
                      }}
                      sessionId={p.id}
                      ssh={p.ssh}
                      initialInput={p.initial}
                      isActive={t.id === activeTabId}
                      isOpen={isOpen}
                      onShellName={handleShellName}
                      onExit={() => { /* pane stays open until user closes it */ }}
                      onFocus={handlePaneFocus}
                    />
                    {t.panes.length > 1 && (
                      <button
                        className="terminal-pane-close"
                        onClick={(e) => handleClosePane(p.id, e)}
                        aria-label="Close pane"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                  {idx < t.panes.length - 1 && (
                    <div
                      className="terminal-pane-resize"
                      onMouseDown={(e) => handlePaneResize(t.id, idx, e)}
                    />
                  )}
                </Fragment>
              ))}
            </div>
          ))}
        </div>

        {snippetsOpen && activePane && (
          <SnippetsMenu
            server={activePane.ssh ? { path: activePane.ssh.path, title: activePane.ssh.title } : undefined}
            onSend={(command, run) => instanceRefs.current.get(activePane.id)?.send(command, run)}
            onClose={() => setSnippetsOpen(false)}
          />
        )}
        {history && activePane && !(locked && activePane.ssh) && <Dialog title="Command history" icon={<History/>} size="lg" onClose={() => showHistory(null)}>
          <DialogBody>
            <input autoFocus aria-label="Search commands" className="w-full rounded-md bg-[var(--color-bg)] border border-[var(--color-border)] px-3 py-2" placeholder="Search commands…" value={query} onChange={e=>search(e.target.value)}/>
            <p className="text-xs my-3 text-[var(--color-text-muted)]">Recognized prompts in this pane only. Select a command to paste without running.</p>
            <div className="max-h-72 overflow-auto">
              {!history.some(c=>c.toLowerCase().includes(query.toLowerCase())) && <p>No matching commands in scrollback.</p>}
              {history.filter(c=>c.toLowerCase().includes(query.toLowerCase())).map(c=><button key={c} className="block w-full text-left font-mono text-xs break-all rounded p-2 hover:bg-[var(--color-bg-tertiary)]" onClick={()=>{showHistory(null);instanceRefs.current.get(activePane.id)?.send(c,false);}}>{c}</button>)}
            </div>
          </DialogBody>
        </Dialog>}
        {sshPicker && <SshConnectDialog onConnect={handleNewSshTab} onClose={() => setSshPicker(false)} />}
      </div>
    );
  },
);
