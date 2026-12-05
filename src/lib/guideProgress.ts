// Which Guide chapters the person has been through to the last step. Kept in standalone localStorage (like
// lib/firstRun.ts) so a preferences reset does not wipe it; only this PC, no account, nothing sent anywhere.

const KEY = "guide:done";

function read(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}

export function guideDone(): Set<string> {
  return new Set(read());
}

export function markGuideDone(id: string): void {
  const now = read();
  if (now.includes(id)) return;
  try { localStorage.setItem(KEY, JSON.stringify([...now, id])); }
  catch { /* storage unavailable: the check mark just won't stay */ }
}

export function resetGuideProgress(): void {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}
