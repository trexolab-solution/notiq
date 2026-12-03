/**
 * "Make Notiq your default text editor". Windows lets no app do that by itself, so this asks now and then (never in
 * a nagging way) and opens Windows' own Default apps page, where the user chooses.
 */
import { invoke } from "@tauri-apps/api/core";
import { toast } from "./toast";

export interface DefaultEditorStatus { supported: boolean; txt: boolean; md: boolean }

/** Never fails: anywhere it can't be known (browser, dev build) it is simply not supported. */
export async function defaultEditorStatus(): Promise<DefaultEditorStatus> {
  try {
    const s = await invoke<DefaultEditorStatus | null>("default_editor_status");
    if (s) return s;
  } catch { /* not the desktop app */ }
  return { supported: false, txt: false, md: false };
}

export async function openDefaultApps(): Promise<void> {
  try {
    await invoke("default_editor_open_settings");
    toast.info("In Windows Settings, choose Notiq for .txt and .md files.", 10_000);
  } catch (e) {
    toast.error(typeof e === "string" ? e : "Couldn't open Windows Settings.");
  }
}

const LAUNCHES = "notiq:launches";
const ASK_AFTER = "notiq:defaultEditorAskAfter";
const NEVER = "never";
/** Not before this launch: first the app has to have been of some use. */
export const FIRST_ASK_LAUNCH = 4;
/** After a question (however it was closed), quiet for this long. */
export const QUIET_MS = 21 * 24 * 60 * 60 * 1000;
const NOTICE_ID = "default-editor";

/** Counts a launch and returns how many there have been (0 when it can't be kept: then nothing is ever asked). */
export function countLaunch(): number {
  try {
    const n = (Number(localStorage.getItem(LAUNCHES)) || 0) + 1;
    localStorage.setItem(LAUNCHES, String(n));
    return n;
  } catch {
    return 0;
  }
}

/** Asks, if this is a good moment. Returns whether it did. */
export async function maybeAskDefaultEditor(launch: number, now = Date.now()): Promise<boolean> {
  if (launch < FIRST_ASK_LAUNCH) return false;
  try {
    const after = localStorage.getItem(ASK_AFTER);
    if (after === NEVER || now < Number(after)) return false;
  } catch {
    return false;
  }
  const status = await defaultEditorStatus();
  if (!status.supported || status.txt) return false;
  // Written before showing: closing the notice any way counts as "not now".
  try { localStorage.setItem(ASK_AFTER, String(now + QUIET_MS)); } catch { return false; }
  const close = () => toast.remove(NOTICE_ID);
  toast.info("Text and Markdown files can open in Notiq instead of Notepad. Windows asks you to make the choice.", {
    id: NOTICE_ID,
    title: "Open text files with Notiq?",
    duration: 0,
    actions: [
      { label: "Set as default", primary: true, onClick: () => { close(); void openDefaultApps(); } },
      { label: "Not now", onClick: close },
      { label: "Don't ask again", onClick: () => { close(); try { localStorage.setItem(ASK_AFTER, NEVER); } catch { /* not remembered */ } } },
    ],
  });
  return true;
}
