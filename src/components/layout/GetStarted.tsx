import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, Rocket, X } from "lucide-react";
import { useAppStore } from "../../store";
import { useVaultStore } from "../../store/vaultStore";
import { vaultList, VAULT_CHANGED_EVENT } from "../../lib/vault";
import { createVaultEntry } from "../../lib/vaultCreate";
import { extensionGuide } from "../../lib/extensionGuide";
import { EXTENSION_NUDGE_EVENT, readNudgeState } from "../../lib/extensionNudge";
import { useSyncStatus } from "../../lib/vaultSync";
import { requestSyncSetup } from "../../lib/syncSurfaces";
import { getLastBackup } from "../../lib/backupReminder";
import {
  markSteps, ONBOARDING_EVENT, ONBOARDING_STEPS, progress, readOnboarding, setOnboardingDismissed, stepsSeen, type StepId,
} from "../../lib/onboarding";
import { isTauri } from "../../lib/tauriWindow";

/** Event that opens the checklist (command palette "Getting started checklist"). */
export const OPEN_GET_STARTED = "onboarding:open";

const ACTIONS: Record<StepId, () => void> = {
  vault: () => { void useVaultStore.getState().ensureUnlocked(); },
  login: () => { void createVaultEntry("login"); },
  server: () => { void createVaultEntry("ssh"); },
  extension: () => extensionGuide.open(),
  sync: () => requestSyncSetup(),
  backup: () => useAppStore.getState().openSettings("vault"),
  switcher: () => window.dispatchEvent(new CustomEvent("app:command-palette")),
};

/** Ticks the steps the app can see are done: the vault, its entry kinds, the extension, sync, a backup. */
function useStepWatcher() {
  const exists = useVaultStore((s) => s.exists);
  const unlocked = useVaultStore((s) => s.unlocked);
  const sync = useSyncStatus();
  useEffect(() => {
    if (!isTauri) return;
    let alive = true;
    const check = async () => {
      let kinds: string[] = [];
      if (exists && unlocked) { try { kinds = (await vaultList()).filter((i) => !i.dir && !i.trashed_at).map((i) => i.ext); } catch { /* keep none */ } }
      if (!alive) return;
      markSteps(stepsSeen({
        vaultExists: exists, kinds, extensionSeen: (readNudgeState().lastSeen ?? 0) > 0,
        syncConfigured: !!sync?.configured, backedUp: getLastBackup() !== null,
      }));
    };
    void check();
    const again = () => void check();
    window.addEventListener(VAULT_CHANGED_EVENT, again);
    window.addEventListener(EXTENSION_NUDGE_EVENT, again);
    window.addEventListener("focus", again);
    return () => { alive = false; window.removeEventListener(VAULT_CHANGED_EVENT, again); window.removeEventListener(EXTENSION_NUDGE_EVENT, again); window.removeEventListener("focus", again); };
  }, [exists, unlocked, sync?.configured]);
}

/**
 * "Get started 3/7" in the status bar until every step is done or the user hides it; it opens a checklist of first
 * steps, each with a button that takes you there. Steps tick themselves as the app sees them done.
 */
export function GetStarted() {
  useStepWatcher();
  const [state, setState] = useState(readOnboarding);
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const sync = () => setState(readOnboarding());
    const show = () => { setOnboardingDismissed(false); setOpen(true); };
    window.addEventListener(ONBOARDING_EVENT, sync);
    window.addEventListener(OPEN_GET_STARTED, show);
    return () => { window.removeEventListener(ONBOARDING_EVENT, sync); window.removeEventListener(OPEN_GET_STARTED, show); };
  }, []);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !btn.current?.contains(t)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  const p = progress(state);
  if ((state.dismissed || p.complete) && !open) return null;

  const go = (id: StepId) => { setOpen(false); ACTIONS[id](); };
  const next = ONBOARDING_STEPS.find((s) => !state.done[s.id]);

  return (
    <>
      <button ref={btn} type="button" className={`status-terminal-btn${open ? " is-active" : ""}`} data-get-started=""
              aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
        <Rocket size={12} aria-hidden />
        <span>Get started {p.done}/{p.total}</span>
      </button>
      {open && createPortal(
        <div ref={panel} role="dialog" aria-labelledby="get-started-title" data-get-started-panel=""
             className="dlg-popover fixed bottom-8 left-2 z-[60] w-[22rem] max-w-[calc(100vw-1rem)] max-h-[calc(100vh-3rem)] overflow-y-auto">
          <div className="flex items-start gap-3 px-4 pt-4">
            <div className="min-w-0 flex-1">
              <h2 id="get-started-title" className="flex items-center gap-2 text-sm font-semibold">
                {p.complete ? <Check size={16} color="var(--color-success)" aria-hidden /> : <Rocket size={16} color="var(--color-primary)" aria-hidden />}
                {p.complete ? "You're all set" : "Get started with Notiq"}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--color-text-muted)]">{p.done} of {p.total} done{next ? ` · next: ${next.title.toLowerCase()}` : ""}</p>
            </div>
            <button type="button" aria-label="Close" onClick={() => setOpen(false)}
                    className="-mr-1.5 -mt-1 rounded-md p-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-tertiary)] hover:text-[var(--color-text)]">
              <X size={14} aria-hidden />
            </button>
          </div>
          <div className="mx-4 mt-3 h-1.5 overflow-hidden rounded-full bg-[var(--color-bg-tertiary)]" role="progressbar" aria-label="Steps done"
               aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done}>
            <div className="h-full rounded-full bg-[var(--color-primary)] transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${(p.done / p.total) * 100}%` }} />
          </div>
          <ul className="mt-2 flex flex-col px-2 pb-2">
            {ONBOARDING_STEPS.map((s) => {
              const done = !!state.done[s.id];
              return (
                <li key={s.id}>
                  <button type="button" onClick={() => go(s.id)} data-step={s.id} data-done={done || undefined}
                          className="group flex w-full items-start gap-3 rounded-lg px-2 py-2 text-left hover:bg-[var(--color-bg-tertiary)]">
                    <span aria-hidden className={`mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border ${done
                      ? "border-[var(--color-success)] bg-[var(--color-success)] text-white" : "border-[var(--color-border)]"}`}>
                      {done && <Check size={11} strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`block text-[13px] font-medium ${done ? "text-[var(--color-text-muted)] line-through decoration-[var(--color-text-muted)]/50" : ""}`}>
                        {s.title}<span className="sr-only">{done ? " (done)" : ""}</span>
                      </span>
                      {!done && <span className="block text-xs text-[var(--color-text-muted)]">{s.text}</span>}
                    </span>
                    {!done && <ChevronRight size={14} aria-hidden className="mt-0.5 shrink-0 text-[var(--color-text-muted)] group-hover:text-[var(--color-text)]" />}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex justify-end border-t border-[var(--color-border)] px-3 py-2">
            <button type="button" onClick={() => { setOpen(false); setOnboardingDismissed(true); }}
                    className="rounded-md px-2 py-1 text-xs text-[var(--color-text-muted)] hover:bg-[var(--color-bg-tertiary)] hover:text-[var(--color-text)]">
              Hide this checklist
            </button>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
