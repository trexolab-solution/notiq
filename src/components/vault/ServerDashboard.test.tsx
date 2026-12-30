// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ED25519_PRIV } from "../../lib/__fixtures__/sshKeys";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("../../lib/toast", () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ServerDashboard } = await import("./ServerDashboard");
const { serverDashboard, DASHBOARD_POLL_MS } = await import("../../lib/serverDashboard");
const { useVaultStore } = await import("../../store/vaultStore");
type Reading = import("../../lib/serverOverview").ServerReading;

const entry = (fields: Record<string, string>) => JSON.stringify({ v: 1, kind: "ssh", title: "", fields, custom: [] });
const FILES: Record<string, string> = {
  "C:/v/Web.nqv": entry({ host: "web.example.com", username: "root", password: "pw" }),
  "C:/v/Db.nqv": entry({ host: "db.example.com", username: "root", password: "pw", privateKey: ED25519_PRIV }),
  "C:/v/Draft.nqv": entry({ host: "", username: "" }),
  "C:/v/New.nqv": entry({ host: "new.example.com", username: "root", password: "pw" }),
};
const reading = (cpu: number | null): Reading => ({
  supported: true, system: "Linux", hostname: "web-01", os: "Ubuntu 24.04", kernel: null, arch: null, cpuModel: null,
  uptimeSecs: 90000, cores: 2, cpuPercent: cpu, load: null,
  memory: { total: 100, used: 40, available: 60, cached: 0 }, swap: null,
  disks: [{ mount: "/", device: "", fsType: "", total: 100, used: 95, available: 5 }], disksMore: 0,
});

let host: HTMLDivElement;
let root: Root;
const flush = (ms = 20) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const card = (name: string) => document.querySelector<HTMLElement>(`[data-server="${name}.nqv"]`);
const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case "vault_status": return { exists: true, unlocked: true };
      case "vault_default_dir": return "C:/v";
      case "vault_list": return [
        { rel: "Web.nqv", ext: "ssh", dir: false, trashed_at: null }, { rel: "Db.nqv", ext: "ssh", dir: false, trashed_at: null },
        { rel: "Draft.nqv", ext: "ssh", dir: false, trashed_at: null }, { rel: "New.nqv", ext: "ssh", dir: false, trashed_at: null },
        { rel: "Note.nqv", ext: "md", dir: false, trashed_at: null },
      ];
      case "vault_read_file": return { content: FILES[args.path as string], ext: "ssh" };
      case "server_overview_open":
        if ((args.path as string).endsWith("New.nqv") && !args.trust) throw `unknown_host:${JSON.stringify({ host: "new.example.com", port: 22, alg: "ssh-ed25519", fp: "SHA256:abc" })}`;
        return undefined;
      case "server_overview_poll": return reading(calls("server_overview_poll").length > 1 ? 30 : null);
      default: return undefined;
    }
  });
  useVaultStore.setState({ unlocked: true, exists: true } as never);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { serverDashboard.close(); root.unmount(); });
  host.remove();
  vi.useRealTimers();
});

describe("ServerDashboard", () => {
  it("shows every saved server, connects those it can, reads them, and closes the connections when closed", async () => {
    await act(async () => { root.render(<ServerDashboard />); serverDashboard.open(); });
    await flush(50);
    expect(document.querySelectorAll("[data-server]")).toHaveLength(4);
    expect(card("Web")?.dataset.state).toBe("live");
    expect(card("Db")?.dataset.state).toBe("choose"); // a key and a password, no preference: asked
    expect(card("Draft")?.dataset.state).toBe("setup");
    expect(card("New")?.dataset.state).toBe("trust"); // never trusted without the user
    expect(calls("server_overview_open").map((c) => c[1].path)).toEqual(["C:/v/New.nqv", "C:/v/Web.nqv"]) // by name;

    await flush(DASHBOARD_POLL_MS);
    expect(card("Web")?.textContent).toContain("30%");
    expect(card("Web")?.textContent).toContain("95%");
    expect(card("Web")?.textContent).toContain("High usage · Disk");
    expect(document.activeElement?.textContent).toBe("Server dashboard");
    expect(card("Web")?.textContent).toContain("Up 1 day");

    await act(async () => { [...card("New")!.querySelectorAll("button")].find((b) => b.textContent === "Trust and connect")!.click(); });
    await flush(50);
    expect(calls("server_overview_open").at(-1)![1].trust).toMatchObject({ fp: "SHA256:abc" });
    expect(card("New")?.dataset.state).toBe("live");

    await act(async () => { serverDashboard.close(); });
    await flush();
    expect(calls("server_overview_close")).toHaveLength(2);
    expect(document.querySelector("[data-server]")).toBeNull();
  });
});
