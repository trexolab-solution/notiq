// @vitest-environment happy-dom
/** The curtain over live server sessions while the vault is locked, and how a window learns that it is. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const invoke = vi.fn();
type Handler = (e: { payload: unknown }) => void;
const handlers = new Map<string, Handler>();
const off = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async (name: string, h: Handler) => { handlers.set(name, h); return off; }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { LockCurtain } = await import("./LockCurtain");
const { initVaultLockMirror, isVaultCurtained, useVaultStore, VAULT_STATE_EVENT } = await import("../../store/vaultStore");

let host: HTMLDivElement;
let root: Root;
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const content = () => host.querySelector<HTMLElement>(".lock-curtain-content")!;
const curtain = () => host.querySelector<HTMLElement>("[data-testid=lock-curtain]");
const onUnlock = vi.fn();
const show = (locked: boolean) => act(async () => {
  root.render(<LockCurtain locked={locked} note="Your SSH session is still running." onUnlock={onUnlock}><input aria-label="shell" /></LockCurtain>);
});

beforeEach(() => {
  invoke.mockReset(); onUnlock.mockReset(); off.mockReset(); handlers.clear();
  useVaultStore.setState({ exists: false, unlocked: false, sealed: false, dialog: null });
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("LockCurtain", () => {
  it("leaves the content alone while unlocked", async () => {
    await show(false);
    expect(curtain()).toBeNull();
    expect(content().hasAttribute("inert")).toBe(false);
    expect(content().getAttribute("aria-hidden")).toBeNull();
  });

  it("locked: the content stays mounted but takes no input, loses the keyboard and gets it back", async () => {
    await show(false);
    const input = host.querySelector("input")!;
    input.focus();
    await show(true);
    expect(host.querySelector("input")).toBe(input); // the same element: the session is not re-created
    expect(content().hasAttribute("inert")).toBe(true);
    expect(content().getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).toBe(curtain()!.querySelector("button")); // out of the content, even out of a frame
    expect(curtain()!.textContent).toContain("Vault locked");
    expect(curtain()!.textContent).toContain("Your SSH session is still running.");
    await show(false);
    expect(curtain()).toBeNull();
    expect(content().hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it("Unlock asks the window to unlock, and a right-click does nothing on the curtain", async () => {
    await show(true);
    await act(async () => { curtain()!.querySelector("button")!.click(); });
    expect(onUnlock).toHaveBeenCalledTimes(1);
    const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    curtain()!.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
  });
});

describe("initVaultLockMirror (the file manager's own window)", () => {
  const say = (unlocked: boolean) => act(async () => { handlers.get(VAULT_STATE_EVENT)!({ payload: { unlocked, source: "main" } }); });
  const lockedNow = () => isVaultCurtained(useVaultStore.getState());

  it("reads the state, then follows every lock and unlock", async () => {
    invoke.mockImplementation(async () => ({ exists: true, unlocked: true }));
    const stop = initVaultLockMirror();
    await tick();
    expect(lockedNow()).toBe(false);
    await say(false);
    expect(lockedNow()).toBe(true);
    await say(true);
    expect(lockedNow()).toBe(false);
    stop();
    expect(off).toHaveBeenCalled();
  });

  it("counts as locked when the state can't be read", async () => {
    invoke.mockImplementation(async () => { throw "no answer"; });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    initVaultLockMirror();
    await tick();
    expect(lockedNow()).toBe(true);
    warn.mockRestore();
  });

  it("a lock that arrives while the status is being read is not undone by the older answer", async () => {
    let answer: (s: unknown) => void = () => {};
    invoke.mockImplementation(() => new Promise((r) => { answer = r; }));
    initVaultLockMirror();
    await tick();
    await say(false);
    await act(async () => { answer({ exists: true, unlocked: true }); });
    expect(lockedNow()).toBe(true);
  });
});

describe("when the curtain may lift", () => {
  const st = () => useVaultStore.getState();

  it("is not down before anything is known, or when there never was a lock and there is no vault", () => {
    expect(isVaultCurtained(st())).toBe(false);
    st().setUnlocked(false);
    expect(isVaultCurtained(st())).toBe(false);
  });

  it("stays down after a lock even when the key file then goes missing, until a real unlock", async () => {
    st().setUnlocked(true);
    st().setUnlocked(false);
    expect(isVaultCurtained(st())).toBe(true);
    invoke.mockImplementation(async (cmd: string) => (cmd === "vault_status" ? { exists: false, unlocked: false } : null));
    await act(async () => { await st().refresh(); });
    expect(st().exists).toBe(false);
    expect(isVaultCurtained(st())).toBe(true);
    st().setUnlocked(true);
    expect(isVaultCurtained(st())).toBe(false);
  });

  it("comes down too when only the backend's status says the vault locked", async () => {
    st().setUnlocked(true);
    invoke.mockImplementation(async (cmd: string) => (cmd === "vault_status" ? { exists: false, unlocked: false } : null));
    await act(async () => { await st().refresh(); });
    expect(isVaultCurtained(st())).toBe(true);
  });
});
