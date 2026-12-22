/**
 * The saved servers whose Server overview the user turned on. It is off until then, so opening an entry never signs
 * in by itself. Per device, in local storage; never stored in the vault.
 */
const KEY = "pref:sshOverviewOn";
const MAX = 200;

const norm = (path: string) => path.split("\\").join("/").toLowerCase();

function read(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === "string") : [];
  } catch { return []; }
}

export function isOverviewOn(path: string | undefined): boolean {
  return !!path && read().includes(norm(path));
}

export function setOverviewOn(path: string | undefined, on: boolean): void {
  if (!path) return;
  try {
    const rest = read().filter((p) => p !== norm(path));
    localStorage.setItem(KEY, JSON.stringify((on ? [...rest, norm(path)] : rest).slice(-MAX)));
  } catch { /* storage unavailable */ }
}
