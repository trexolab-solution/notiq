import { useCallback, useEffect, useState } from "react";
import { autofillStatus } from "../lib/autofill";
import { isTauri } from "../lib/tauriWindow";
import {
  EXTENSION_NUDGE_EVENT, isExtensionConnected, readNudgeState, recordExtensionSeen,
} from "../lib/extensionNudge";

export interface ExtensionStatus {
  /** The extension was seen within the last 14 days (this run or an earlier one). */
  connected: boolean;
  /** Newest sighting known, ms epoch. */
  lastSeenMs: number | null;
  /** Browser autofill is available on this platform. */
  supported: boolean;
  /** The first answer from the app hasn't arrived yet. */
  loading: boolean;
  refresh: () => Promise<void>;
}

/**
 * Whether the browser extension is connected. Asks the app for its status (`autofill_status`), remembers the newest
 * "extension last seen" time across restarts, and optionally keeps polling (the guide's "Waiting…" step).
 */
export function useExtensionStatus(opts: { enabled?: boolean; pollMs?: number } = {}): ExtensionStatus {
  const { enabled = true, pollMs } = opts;
  const [stored, setStored] = useState(() => readNudgeState().lastSeen);
  const [live, setLive] = useState<number | null>(null);
  const [supported, setSupported] = useState(false);
  const [loading, setLoading] = useState(enabled && isTauri);

  const refresh = useCallback(async () => {
    if (!isTauri) return;
    try {
      const s = await autofillStatus();
      setSupported(s.supported);
      setLive(s.extension_last_seen_ms);
      recordExtensionSeen(s.extension_last_seen_ms);
    } catch { /* bridge not ready: keep what we know */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    const sync = () => setStored(readNudgeState().lastSeen);
    window.addEventListener(EXTENSION_NUDGE_EVENT, sync);
    return () => window.removeEventListener(EXTENSION_NUDGE_EVENT, sync);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    if (!pollMs) return;
    const t = setInterval(() => { void refresh(); }, pollMs);
    return () => clearInterval(t);
  }, [enabled, pollMs, refresh]);

  const lastSeenMs = Math.max(stored ?? 0, live ?? 0) || null;
  return { connected: isExtensionConnected(lastSeenMs, Date.now()), lastSeenMs, supported, loading, refresh };
}
