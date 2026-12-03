// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
const vaultUnlock = vi.fn(async (_password: string) => {});
vi.mock("../../../lib/vault", async (orig) => ({
  ...(await orig<typeof import("../../../lib/vault")>()),
  vaultUnlock: (p: string) => vaultUnlock(p),
}));
let helloEnabled = false;
const helloUnlock = vi.fn(async () => {});
vi.mock("../../../lib/hello", async (orig) => ({
  ...(await orig<typeof import("../../../lib/hello")>()),
  helloStatus: async () => ({ enabled: helloEnabled }),
  helloUnlock: () => helloUnlock(),
}));
let method: "password" | "hello" = "password";
vi.mock("../../../lib/unlockMethod", () => ({ getUnlockMethod: () => method, setUnlockMethod: () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The real dialog around the shared unlock form.
const { FilesWindowUnlockDialog } = await import("../../remote/FilesWindowUnlockDialog");

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const field = () => document.querySelector<HTMLInputElement>("#files-unlock-password")!;
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;

const render = () => act(async () => { root.render(<FilesWindowUnlockDialog onClose={onClose} />); });

const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), value);
  field().dispatchEvent(new Event("input", { bubbles: true }));
});

const submit = () => act(async () => { document.querySelector("form")!.requestSubmit(); });

/** An unlock attempt that stays running until the test ends it. */
function pending() {
  let reject!: (e: unknown) => void;
  vaultUnlock.mockImplementationOnce(() => new Promise<void>((_, r) => { reject = r; }));
  return { fail: () => act(async () => { reject("Wrong password"); }) };
}

const expectSelected = () => {
  expect(document.activeElement).toBe(field());
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, field().value.length]);
};

beforeEach(() => {
  vaultUnlock.mockReset();
  vaultUnlock.mockImplementation(async () => {});
  helloUnlock.mockReset();
  onClose.mockClear();
  helloEnabled = false;
  method = "password";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

describe("focus in the Unlock vault dialog", () => {
  it("starts in the master password field", async () => {
    await render();
    expect(document.activeElement).toBe(field());
  });

  it("stays in the field while busy, and selects the wrong text afterwards", async () => {
    await render();
    await type("nope");
    const attempt = pending();
    await submit();
    expect(field().disabled).toBe(false);
    expect(field().readOnly).toBe(true);
    expect(document.activeElement).toBe(field());
    await attempt.fail();
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Wrong password");
    expect(field().readOnly).toBe(false);
    expectSelected();
  });

  it("comes back after clicking Unlock, also when the same error repeats", async () => {
    await render();
    await type("nope");
    for (let i = 0; i < 2; i++) {
      const attempt = pending();
      await act(async () => { button("Unlock").focus(); button("Unlock").click(); });
      // A button that turns busy (disabled) drops the focus to the page.
      await act(async () => { (document.activeElement as HTMLElement).blur(); });
      await attempt.fail();
      expectSelected();
    }
    expect(vaultUnlock).toHaveBeenCalledTimes(2);
  });

  it("comes back for a repeated empty submit", async () => {
    await render();
    for (let i = 0; i < 2; i++) {
      await act(async () => { button("Cancel").focus(); });
      await submit();
      expect(document.activeElement).toBe(field());
    }
    expect(vaultUnlock).not.toHaveBeenCalled();
  });

  it("does not submit twice while busy", async () => {
    await render();
    await type("pw");
    const attempt = pending();
    await act(async () => {
      const form = document.querySelector("form")!;
      form.requestSubmit();
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(vaultUnlock).toHaveBeenCalledTimes(1);
    await attempt.fail();
  });

  it("leaves the focus on a control the user moves to", async () => {
    await render();
    await type("nope");
    vaultUnlock.mockRejectedValueOnce("Wrong password");
    await submit();
    await act(async () => { button("Cancel").focus(); });
    await render();
    expect(document.activeElement).toBe(button("Cancel"));
  });

  it("goes to the field when switching from PC sign-in to the master password", async () => {
    helloEnabled = true;
    method = "hello";
    await render();
    const link = button("Use master password");
    await act(async () => { link.focus(); link.click(); });
    expect(document.activeElement).toBe(field());
  });
});
