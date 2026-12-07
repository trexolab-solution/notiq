import { percentOf, type ServerReading } from "./serverOverview";

/**
 * The server dashboard: every saved SSH server in one grid with its live CPU, memory, fullest disk and uptime.
 * A small shared open/closed state (like lib/extensionGuide.ts) so the command palette and the vault can open it,
 * plus the pure helpers the grid is built with. The readings themselves come from the overview backend
 * (lib/serverOverview.ts), one connection per server, closed when the dashboard closes.
 */

type Listener = () => void;
let isOpen = false;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

export const serverDashboard = {
  isOpen: () => isOpen,
  open() { if (!isOpen) { isOpen = true; emit(); } },
  close() { if (isOpen) { isOpen = false; emit(); } },
  subscribe(l: Listener): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
};

/** Time between readings of each server while the dashboard is open. */
export const DASHBOARD_POLL_MS = 5000;
/** Most sign-ins under way at once (many servers at once can look like an attack to a firewall). */
export const MAX_CONNECTING = 3;

/** The saved servers in a vault listing, by name. */
export function dashboardEntries(items: { rel: string; ext: string; dir?: boolean; trashed_at?: number | null }[]): { rel: string; name: string }[] {
  return items
    .filter((i) => i.ext === "ssh" && !i.dir && !i.trashed_at)
    .map((i) => ({ rel: i.rel, name: i.rel.replace(/\.nqv$/i, "").split("/").pop() || i.rel }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

export interface ServerSummary {
  cpu: number | null;
  memory: number | null;
  /** The fullest disk, as a percentage, and its mount point. */
  disk: { pct: number; mount: string } | null;
  uptimeSecs: number | null;
}

/** The handful of numbers a dashboard card shows. */
export function summarize(r: ServerReading): ServerSummary {
  const fullest = r.disks.reduce<{ pct: number; mount: string } | null>((m, d) => {
    const pct = percentOf(d.used, d.total);
    return !m || pct > m.pct ? { pct, mount: d.mount } : m;
  }, null);
  return {
    cpu: r.cpuPercent,
    memory: r.memory ? percentOf(r.memory.used, r.memory.total) : null,
    disk: fullest,
    uptimeSecs: r.uptimeSecs,
  };
}

/** Worst first: a server with a full disk or a busy CPU is the one to look at. */
export function worstPercent(s: ServerSummary): number {
  return Math.max(s.cpu ?? 0, s.memory ?? 0, s.disk?.pct ?? 0);
}

/**
 * Runs `jobs` with at most `limit` running at once, in order; resolves when all have settled. A job that throws
 * doesn't stop the others.
 */
export async function runLimited(jobs: (() => Promise<unknown>)[], limit: number): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      try { await job(); } catch { /* reported by the job itself */ }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, jobs.length)) }, lane));
}
