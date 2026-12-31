import { useEffect, useState, useRef } from "react";
import { useVaultStore } from "../../store/vaultStore";
import { useAppStore } from "../../store";
import {
  readWorkspace,
  rememberWorkspace,
  rememberEvent,
  resume,
  saveWorkspace,
  snapshot,
  workspaceEvent,
  type Snapshot,
} from "../../lib/workspaceRestore";
import type { UseTerminalPanelResult } from "../../hooks/useTerminalPanel";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { toast } from "../../lib/toast";

export function WorkspaceRestore({ term }: { term: UseTerminalPanelResult }) {
  const unlocked = useVaultStore((s) => s.unlocked);
  const [enabled, enable] = useState(rememberWorkspace);
  const [offer, show] = useState<Snapshot | null>(null);
  const [ready, start] = useState(false);
  const seen = useRef(false);
  useEffect(() => {
    const toggle = () => {
      enable(rememberWorkspace());
      show(null);
      seen.current = true;
      start(true);
    };
    window.addEventListener(rememberEvent, toggle);
    return () => window.removeEventListener(rememberEvent, toggle);
  }, []);
  useEffect(() => {
    if (!unlocked || !enabled) {
      show(null);
      return;
    }
    if (seen.current) return;
    let live = true;
    readWorkspace()
      .then((s) => {
        if (!live) return;
        if (s && (s.files.length || s.terminal.groups.length)) show(s);
        else {
          seen.current = true;
          start(true);
        }
      })
      .catch(() => {
        if (live) toast.error("Your previous workspace could not be opened.");
      });
    return () => {
      live = false;
    };
  }, [enabled, unlocked]);
  useEffect(() => {
    if (!enabled || !unlocked || !ready) return;
    let timer: number;
    const write = () => {
      const files = useAppStore
        .getState()
        .tabs.flatMap((t) =>
          t.remote ? [{ path: t.remote.path, auth: t.remote.auth, title: t.title.replace(/^Files · /, "") }] : [],
        );
      void saveWorkspace(snapshot(files, term.layout, term.height, term.width, term.isOpen));
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = window.setTimeout(write, 350);
    };
    const off = useAppStore.subscribe((next, last) => {
      if (next.tabs !== last.tabs) schedule();
    });
    window.addEventListener(workspaceEvent, schedule);
    schedule();
    return () => {
      clearTimeout(timer);
      off();
      window.removeEventListener(workspaceEvent, schedule);
    };
  }, [enabled, unlocked, ready, term.layout, term.height, term.width, term.isOpen]);
  if (!offer || !unlocked || !enabled) return null;
  const finish = () => {
    seen.current = true;
    show(null);
    start(true);
  };
  const panes = offer.terminal.groups.flatMap((g) => g.panes);
  const servers = [
    ...new Set([...offer.files.map((f) => f.title), ...panes.flatMap((p) => (p.ssh ? [p.ssh.title] : []))]),
  ];
  return (
    <ConfirmDialog
      title="Restore your workspace?"
      message={`Reopen ${offer.files.length} file tabs and ${panes.length} fresh terminal panes. ${servers.length ? "Reconnect to " + servers.join(", ") + ". " : ""}Commands and unsaved remote edits are never replayed.`}
      confirmLabel="Restore workspace"
      cancelLabel="Start fresh"
      onCancel={finish}
      onConfirm={() => {
        if (useVaultStore.getState().unlocked) resume(offer, useAppStore.getState().openRemoteFiles);
        finish();
      }}
    />
  );
}
