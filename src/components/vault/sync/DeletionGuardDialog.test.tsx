// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { DeletionGuardView, DeletionGuardDialog } = await import("./DeletionGuardDialog");
const { useSyncStore } = await import("../../../lib/vaultSync");
const { useDeletionGuardUi } = await import("../../../lib/syncDeletionGuard");
type PendingDeletions = import("../../../lib/vaultSync").PendingDeletions;

const pending: PendingDeletions = {
  removing: 8, remoteLive: 10, reason: "large", backupDir: "C:/app/backups",
  titles: ["Bank", "Mail", "Wifi", "Router", "Git", "Extra"],
};
const btn = (t: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === t) as HTMLButtonElement | undefined;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const mount = async (node: React.ReactElement) => {
  host = document.createElement("div"); document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(node); });
};
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  host?.remove(); root = null; host = null;
  useSyncStore.setState({ status: null });
  useDeletionGuardUi.setState({ dismissedKey: null, busy: null });
});

describe("DeletionGuardView", () => {
  it("is an accessible alertdialog with counts, up to 5 titles, backup folder; focus on the safe action", async () => {
    await mount(<DeletionGuardView pending={pending} busy={null} onRestore={vi.fn()} onApply={vi.fn()} onLater={vi.fn()} />);
    const dlg = document.querySelector('[role="alertdialog"]')!;
    expect(dlg.getAttribute("aria-modal")).toBe("true");
    expect(dlg.textContent).toContain("Delete 8 items from Google Drive?");
    expect(dlg.textContent).toContain("8 of 10 items");
    expect(dlg.querySelectorAll("li")).toHaveLength(6); // 5 titles + "and 3 more"
    expect(dlg.textContent).toContain("and 3 more");
    expect(dlg.textContent).not.toContain("Extra");
    expect(dlg.textContent, "the long folder isn't part of the text").not.toContain("C:/app/backups");
    expect(dlg.querySelector('[title="Backup folder: C:/app/backups"]')?.textContent).toContain("A backup is saved");
    expect(document.activeElement).toBe(btn("Restore items"));
  });

  it("stays open on a click outside it; Escape still means 'later'", async () => {
    const onLater = vi.fn();
    await mount(<DeletionGuardView pending={pending} busy={null} onRestore={vi.fn()} onApply={vi.fn()} onLater={onLater} />);
    const scrim = document.querySelector<HTMLElement>(".dlg-scrim")!;
    await act(async () => { scrim.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(onLater).not.toHaveBeenCalled();
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(onLater).toHaveBeenCalledTimes(1);
  });

  it("buttons call their handlers; busy disables them", async () => {
    const onRestore = vi.fn(), onApply = vi.fn(), onLater = vi.fn();
    await mount(<DeletionGuardView pending={pending} busy={null} onRestore={onRestore} onApply={onApply} onLater={onLater} />);
    await act(async () => { btn("Delete everywhere")!.click(); });
    await act(async () => { btn("Restore items")!.click(); });
    await act(async () => { btn("Later")!.click(); });
    expect([onApply, onRestore, onLater].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
    await act(async () => { root!.render(<DeletionGuardView pending={pending} busy="apply" onRestore={onRestore} onApply={onApply} onLater={onLater} />); });
    expect(btn("Later")!.disabled).toBe(true);
  });
});

describe("DeletionGuardDialog (store driven)", () => {
  const st = (state: "awaitingConfirm" | "idle") => ({
    configured: true, provider: "gdrive" as const, account: "a", enabled: true, state, lastSyncedMs: null, lastError: null,
    pending: false, deviceId: "d", deviceName: "D", pendingDeletions: state === "idle" ? null : pending,
  });
  it("shows while awaiting, 'Later' hides it, Review reopens it", async () => {
    useSyncStore.setState({ status: st("awaitingConfirm") });
    await mount(<DeletionGuardDialog />);
    expect(document.querySelector('[role="alertdialog"]')).toBeTruthy();
    await act(async () => { btn("Later")!.click(); });
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await act(async () => { useDeletionGuardUi.getState().reopen(); });
    expect(document.querySelector('[role="alertdialog"]')).toBeTruthy();
  });
  it("renders nothing when not awaiting", async () => {
    useSyncStore.setState({ status: st("idle") });
    await mount(<DeletionGuardDialog />);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
});
