/**
 * The "Get started" checklist: a handful of first steps, each ticked by itself once the app sees it done (a vault,
 * a saved login, a server, the browser extension, sync, a backup, the quick switcher). A step stays ticked once
 * seen, so a locked vault doesn't untick it. Kept in localStorage; nothing is sent anywhere.
 */

export const ONBOARDING_STEPS = [
  { id: "vault", title: "Create your vault", text: "An encrypted place for passwords, keys and private notes." },
  { id: "login", title: "Save a login", text: "Keep a site's username, password and 2-step code together." },
  { id: "server", title: "Add an SSH server", text: "Connect in the built-in terminal and file manager in one click." },
  { id: "extension", title: "Install the browser extension", text: "Fill logins and 2-step codes in your browser." },
  { id: "sync", title: "Turn on sync", text: "Keep your vault the same on all your devices." },
  { id: "backup", title: "Make a backup", text: "One file that restores everything if this PC is lost." },
  { id: "switcher", title: "Try the quick switcher", text: "Press Ctrl+K to jump to any note, entry, server or command." },
] as const;

export type StepId = (typeof ONBOARDING_STEPS)[number]["id"];
export interface OnboardingState { done: Partial<Record<StepId, number>>; dismissed: boolean }

const KEY = "pref:onboarding";
export const ONBOARDING_EVENT = "onboarding:changed";
const IDS = new Set<string>(ONBOARDING_STEPS.map((s) => s.id));

export function readOnboarding(): OnboardingState {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<OnboardingState> | null;
    const done: OnboardingState["done"] = {};
    if (o && typeof o.done === "object" && o.done) {
      for (const [k, v] of Object.entries(o.done)) if (IDS.has(k) && typeof v === "number" && v > 0) done[k as StepId] = v;
    }
    return { done, dismissed: o?.dismissed === true };
  } catch { return { done: {}, dismissed: false }; }
}

function write(s: OnboardingState) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
  window.dispatchEvent(new Event(ONBOARDING_EVENT));
}

/** Ticks the steps in `ids` that aren't ticked yet (nothing is written when nothing changes). */
export function markSteps(ids: StepId[], now = Date.now()): void {
  const s = readOnboarding();
  const fresh = ids.filter((id) => !s.done[id]);
  if (!fresh.length) return;
  for (const id of fresh) s.done[id] = now;
  write(s);
}

export const setOnboardingDismissed = (dismissed: boolean) => write({ ...readOnboarding(), dismissed });

/** Steps ticked, out of all. */
export function progress(s: OnboardingState): { done: number; total: number; complete: boolean } {
  const done = ONBOARDING_STEPS.filter((st) => s.done[st.id]).length;
  return { done, total: ONBOARDING_STEPS.length, complete: done === ONBOARDING_STEPS.length };
}

/** Which steps what the app knows right now shows as done. */
export function stepsSeen(i: {
  vaultExists: boolean; kinds: readonly string[]; extensionSeen: boolean; syncConfigured: boolean; backedUp: boolean;
}): StepId[] {
  const out: StepId[] = [];
  if (i.vaultExists) out.push("vault");
  if (i.kinds.includes("login")) out.push("login");
  if (i.kinds.includes("ssh")) out.push("server");
  if (i.extensionSeen) out.push("extension");
  if (i.syncConfigured) out.push("sync");
  if (i.backedUp) out.push("backup");
  return out;
}
