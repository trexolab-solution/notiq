// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const warning = vi.fn();
vi.mock("../../lib/toast", () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: (...a: unknown[]) => warning(...a), dismiss: vi.fn() } }));
vi.mock("./VaultHealthDialog", () => ({ VaultHealthDialog: () => <div data-testid="health" /> }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ExpiryReminder, REMINDER_DELAY_MS } = await import("./ExpiryReminder");
const { useVaultStore } = await import("../../store/vaultStore");
const { healthDialog } = await import("../../lib/healthDialog");

const secret = (kind: string, title: string, fields: Record<string, string>) => JSON.stringify({ v: 1, kind, title, fields, custom: [] });
const FILES: Record<string, { content: string; ext: string }> = {
  "C:/v/Visa.nqv": { content: secret("card", "Visa", { expiry: "01/20" }), ext: "card" },
  "C:/v/IDE.nqv": { content: secret("license", "IDE", { renews: "2099-01-01" }), ext: "license" },
};

let host: HTMLDivElement;
let root: Root;
const flush = (ms = 20) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  warning.mockReset();
  invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case "vault_default_dir": return "C:/v";
      case "vault_list": return [
        { rel: "Visa.nqv", ext: "card", dir: false, trashed_at: null }, { rel: "IDE.nqv", ext: "license", dir: false, trashed_at: null },
        { rel: "Note.nqv", ext: "md", dir: false, trashed_at: null },
      ];
      case "vault_read_file": return FILES[args.path as string];
      default: return undefined;
    }
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  healthDialog.close();
  useVaultStore.setState({ unlocked: false } as never);
  vi.useRealTimers();
});

describe("ExpiryReminder", () => {
  it("after unlocking, tells about an expired card once a day, and Review opens Vault health", async () => {
    useVaultStore.setState({ unlocked: true } as never);
    await act(async () => { root.render(<ExpiryReminder />); });
    await flush(REMINDER_DELAY_MS + 50);
    expect(warning).toHaveBeenCalledTimes(1);
    const [msg, opts] = warning.mock.calls[0];
    expect(msg).toMatch(/^Visa: expired on/);
    expect(opts.title).toBe("Card needs attention");
    expect(invoke.mock.calls.filter((c) => c[0] === "vault_read_file").map((c) => c[1].path)).toEqual(["C:/v/Visa.nqv", "C:/v/IDE.nqv"]);

    await act(async () => { opts.actions[0].onClick(); });
    expect(document.querySelector("[data-testid=health]")).toBeTruthy();

    // Locked and unlocked again the same day: not again.
    await act(async () => { useVaultStore.setState({ unlocked: false } as never); });
    expect(document.querySelector("[data-testid=health]")).toBeNull();
    await act(async () => { useVaultStore.setState({ unlocked: true } as never); });
    await flush(REMINDER_DELAY_MS + 50);
    expect(warning).toHaveBeenCalledTimes(1);
  });

  it("says nothing when nothing is running out", async () => {
    FILES["C:/v/Visa.nqv"] = { content: secret("card", "Visa", { expiry: "01/99" }), ext: "card" };
    useVaultStore.setState({ unlocked: true } as never);
    await act(async () => { root.render(<ExpiryReminder />); });
    await flush(REMINDER_DELAY_MS + 50);
    expect(warning).not.toHaveBeenCalled();
  });
});
