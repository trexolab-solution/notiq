// @vitest-environment happy-dom
/**
 * WebDAV sharing: every way of starting asks in the "Start sharing" dialog first, the password never reaches
 * localStorage, and "Put the password in the QR code" is on unless the user turned it off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const running = { url: "http://192.168.1.5:8080", username: "anna", password: "s3cret-pass-9", folder: "C:/share", upload: true, manage: false, https: false, fingerprint: null };
let server: typeof running | null = null;
const invoke = vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => {
  if (cmd === "webdav_start") { server = running; return server; }
  if (cmd === "webdav_stop") { server = null; return undefined; }
  return server;
});
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));
const pickFolder = vi.fn(async (): Promise<string | null> => "C:/picked");
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: () => pickFolder() }));
vi.mock("../../../lib/tauriWindow", () => ({ isTauri: true, appWin: null }));
const openSettings = vi.fn();
vi.mock("../../../store", () => ({ useAppStore: { getState: () => ({ openSettings }) } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { getQrWithLogin, quickToggleShare, useShareStore } = await import("../../../lib/webdavShare");
const { ShareStartDialog } = await import("./ShareStartDialog");
const { WebdavShareSettings } = await import("./WebdavShareSettings");
const { ShareIndicator } = await import("../../layout/ShareIndicator");

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  server = null;
  invoke.mockClear();
  openSettings.mockClear();
  useShareStore.setState({ info: null, busy: false, user: "", pass: "", passMade: false, https: false, upload: true, manage: false, folder: "C:/share", qrLogin: true, startDialog: null });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

const render = (ui: React.ReactNode) => act(async () => { root.render(ui); });
const dialog = () => document.querySelector<HTMLElement>('form[role="dialog"]');
const button = (text: string, within: ParentNode = document) =>
  Array.from(within.querySelectorAll("button")).find((b) => b.textContent?.trim() === text)!;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const started = () => invoke.mock.calls.filter((c) => c[0] === "webdav_start");
const type = (el: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const userInput = () => dialog()!.querySelector<HTMLInputElement>('input[placeholder="notiq"]')!;
const passInput = () => dialog()!.querySelector<HTMLInputElement>('input[aria-label="Password"]')!;
const storage = () => JSON.stringify(Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i)!)));

describe("QR code with the password: default", () => {
  it("is on when unset or '1', off when the user turned it off", () => {
    expect(getQrWithLogin()).toBe(true);
    localStorage.setItem("notiq.webdavQrLogin", "1");
    expect(getQrWithLogin()).toBe(true);
    localStorage.setItem("notiq.webdavQrLogin", "0");
    expect(getQrWithLogin()).toBe(false);
  });

  it("the settings row is 'modified' only when off, and reset turns it on again", async () => {
    await render(<WebdavShareSettings />);
    const row = () => document.getElementById("setting-share.qr-login")!;
    expect(row().hasAttribute("data-modified")).toBe(false);
    await click(row().querySelector('[role="switch"]')!);
    expect(localStorage.getItem("notiq.webdavQrLogin")).toBe("0");
    expect(row().hasAttribute("data-modified")).toBe(true);
    await click(row().querySelector('[aria-label^="Reset"]')!);
    expect(useShareStore.getState().qrLogin).toBe(true);
    expect(getQrWithLogin()).toBe(true);
    expect(row().hasAttribute("data-modified")).toBe(false);
  });

  it("the settings QR code follows the choice", async () => {
    server = running;
    await render(<WebdavShareSettings />);
    const label = () => document.querySelector('[data-testid="webdav-share-info"] svg[role="img"]')!.getAttribute("aria-label");
    expect(label()).toBe("QR code with the address and password");
    await act(async () => { useShareStore.getState().setQrLogin(false); });
    expect(label()).toBe("QR code with the address");
  });
});

describe("Start sharing dialog", () => {
  const openDialog = async () => {
    await render(<ShareStartDialog />);
    await act(async () => { useShareStore.getState().openStartDialog(); });
  };

  it("does not start until Start is pressed, and Cancel saves nothing", async () => {
    await openDialog();
    expect(dialog()!.textContent).toContain("Anyone on the same Wi-Fi can read the password");
    expect(dialog()!.textContent).toContain("compare the fingerprint");
    expect(dialog()!.textContent).toContain("QR code will contain the password");
    await type(userInput(), "anna");
    await click(dialog()!.querySelector('[data-value="https"]')!);
    expect(started()).toHaveLength(0);
    await click(button("Cancel", dialog()!));
    expect(dialog()).toBeNull();
    expect(started()).toHaveLength(0);
    expect(useShareStore.getState().https).toBe(false);
    expect(localStorage.getItem("notiq.webdavUser")).toBeNull();
  });

  it("disables Start without a folder; Choose fills it", async () => {
    useShareStore.setState({ folder: "" });
    await openDialog();
    expect(button("Start", dialog()!).disabled).toBe(true);
    await click(button("Choose…", dialog()!));
    expect(button("Start", dialog()!).disabled).toBe(false);
    expect(started()).toHaveLength(0);
  });

  it("disables Start for an invalid sign-in", async () => {
    await openDialog();
    await type(passInput(), "short");
    expect(button("Start", dialog()!).disabled).toBe(true);
    expect(dialog()!.textContent).toContain("at least 8 characters");
    await type(passInput(), "");
    await type(userInput(), "a:b");
    expect(button("Start", dialog()!).disabled).toBe(true);
    expect(started()).toHaveLength(0);
  });

  it("Start saves the choices and starts, without writing the password to localStorage", async () => {
    await openDialog();
    await type(userInput(), "anna");
    await type(passInput(), "s3cret-pass-9");
    await click(dialog()!.querySelector('[data-value="https"]')!);
    await click(button("Start", dialog()!));
    expect(started()).toHaveLength(1);
    expect(started()[0][1]).toEqual({ folder: "C:/share", username: "anna", password: "s3cret-pass-9", upload: true, manage: false, https: true });
    expect(dialog()).toBeNull();
    expect(localStorage.getItem("notiq.webdavFolder")).toBe("C:/share");
    expect(localStorage.getItem("notiq.webdavUser")).toBe("anna");
    expect(localStorage.getItem("notiq.webdavHttps")).toBe("1");
    expect(storage()).not.toContain("s3cret-pass-9");
  });

  it("Generate fills a password that is not stored", async () => {
    await openDialog();
    await click(dialog()!.querySelector('button[aria-label="Generate password"]')!);
    const made = passInput().value;
    expect(made).toHaveLength(12);
    await click(button("Start", dialog()!));
    expect(started()).toHaveLength(1);
    expect(storage()).not.toContain(made);
  });

  it("stays open and shows why when starting fails", async () => {
    await openDialog();
    invoke.mockImplementationOnce(async () => { throw "That folder is gone."; });
    await click(button("Start", dialog()!));
    expect(dialog()!.textContent).toContain("That folder is gone.");
  });
});

describe("the sign-in stays in the fields while the app runs", () => {
  it("also a made-up password, after stopping and opening again, without writing it to localStorage", async () => {
    await render(<ShareStartDialog />);
    await act(async () => { useShareStore.getState().openStartDialog(); });
    expect(passInput().value).toBe("");
    await click(button("Start", dialog()!));
    await act(async () => { await useShareStore.getState().stop(); useShareStore.getState().openStartDialog(); });
    expect(passInput().value).toBe("s3cret-pass-9");
    expect(storage()).not.toContain("s3cret-pass-9");
  });
});

describe("a restart and a made-up password", () => {
  const passwords = () => started().map((c) => (c[1] as { password: string }).password);

  it("gets a new one, while a chosen one stays", async () => {
    const share = () => useShareStore.getState();
    await act(async () => { await share().start("C:/share"); });
    await act(async () => { await share().restart("C:/share"); });
    expect(passwords(), "both starts ask for a made-up one").toEqual(["", ""]);
    await act(async () => { await share().stop(); share().setLogin("anna", "chosen-by-me-1"); await share().start("C:/share"); });
    useShareStore.setState({ pass: "chosen-by-me-1" }); // the stand-in server always answers with its own
    await act(async () => { await share().restart("C:/share"); });
    expect(passwords().slice(2)).toEqual(["chosen-by-me-1", "chosen-by-me-1"]);
  });
});

describe("every way of starting opens the dialog", () => {
  const expectAsked = () => {
    expect(dialog()?.textContent).toContain("Start sharing");
    expect(started()).toHaveLength(0);
  };

  it("settings switch (also with no folder yet); switching off stops at once", async () => {
    useShareStore.setState({ folder: "" });
    await render(<><WebdavShareSettings /><ShareStartDialog /></>);
    const toggle = () => document.querySelector('[role="switch"][aria-label="Share with phone"]')!;
    await click(toggle());
    expectAsked();
    server = running;
    await act(async () => { useShareStore.setState({ info: running, startDialog: null }); });
    await click(toggle());
    expect(invoke.mock.calls.some((c) => c[0] === "webdav_stop")).toBe(true);
    expect(dialog()).toBeNull();
  });

  it("status bar: Start sharing", async () => {
    await render(<><ShareIndicator /><ShareStartDialog /></>);
    await click(document.querySelector('[aria-label="WebDAV, off: open the panel"]')!);
    await click(button("Start sharing"));
    expectAsked();
  });

  it("command palette and tray (quickToggleShare): asks, then opens the settings once started; again stops", async () => {
    await render(<ShareStartDialog />);
    await act(async () => { await quickToggleShare(openSettings); });
    expectAsked();
    expect(openSettings).not.toHaveBeenCalled();
    await click(button("Start", dialog()!));
    expect(openSettings).toHaveBeenCalledWith("share", "share.enabled");
    await act(async () => { await quickToggleShare(openSettings); });
    expect(useShareStore.getState().info).toBeNull();
    expect(dialog()).toBeNull();
  });
});

describe("what the phone may do", () => {
  it("the start dialog says it, and warns when deleting is allowed", async () => {
    await render(<ShareStartDialog />);
    await act(async () => useShareStore.getState().openStartDialog());
    const line = () => document.querySelector('[data-testid="share-start-access"]')!.textContent;
    expect(line()).toBe("A phone can: uploads allowed.");
    await act(async () => useShareStore.setState({ manage: true }));
    expect(line()).toContain("full access");
    expect(line()).toContain("deleting files");
  });
});
