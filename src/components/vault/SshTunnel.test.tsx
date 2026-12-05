// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const changed: ((e?: unknown) => void)[] = [];
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, cb: () => void) => { if (name === "ssh-tunnel:changed") changed.push(cb); return () => {}; },
}));
const openUrl = vi.fn(async (_u: string) => {});
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: (u: string) => openUrl(u) }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async () => {}) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { TunnelButtons, TunnelLine, useSshTunnel } = await import("./SshTunnel");
type Status = import("../../lib/sshTerminal").SshTunnelStatus;

const PATH = "C:/vault/SSH/Demo.nqv";
const CFG = { localPort: 8080, host: "localhost", port: 3000 };
const NEVER: Status = { saved: null, lastConnected: null, phase: null, running: null, error: null, note: null };
const SAVED: Status = { ...NEVER, saved: CFG, lastConnected: 1 };
const ON: Status = { ...SAVED, phase: "on", running: CFG };

function Harness({ blocked = false }: { blocked?: boolean }) {
  const tunnel = useSshTunnel(PATH, true);
  return (
    <div>
      <TunnelButtons path={PATH} tunnel={tunnel} blocked={blocked} why={blocked ? "Save this entry (Ctrl+S) first." : null} />
      <TunnelLine status={tunnel.status} />
    </div>
  );
}

let host: HTMLDivElement;
let root: Root;
let status: Status;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const btn = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const byText = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const calls = (cmd: string) => invoke.mock.calls.filter((c) => c[0] === cmd);
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = async (id: string, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(id), value);
    field(id).dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const render = async (blocked = false) => { await act(async () => { root.render(<Harness blocked={blocked} />); }); await flush(); };

beforeEach(() => {
  status = NEVER;
  changed.length = 0;
  openUrl.mockClear();
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: { config?: typeof CFG | null }) => {
    if (cmd === "ssh_tunnel_start") {
      const cfg = args.config ?? status.saved!;
      status = { saved: cfg, lastConnected: 2, phase: "on", running: cfg, error: null, note: null };
    }
    if (cmd === "ssh_tunnel_stop") status = { ...status, phase: null, running: null };
    if (cmd === "ssh_tunnel_remove") status = NEVER;
    return status;
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

describe("SshTunnel", () => {
  it("is one icon button until a tunnel has worked, then asks for the ports and keeps them", async () => {
    await render();
    expect(btn("Connect tunnel")).toBeNull();
    await click(btn("Set up a tunnel"));
    const dialog = document.querySelector('[data-testid="ssh-tunnel-dialog"]')!;
    expect(dialog.textContent).toContain("Set up a tunnel");
    expect(byText("Save & connect")!.disabled).toBe(true);

    // The port on this PC follows the server's until it is typed.
    await type("ssh-tunnel-server-port", "3000");
    expect(field("ssh-tunnel-port").value).toBe("3000");
    await type("ssh-tunnel-port", "8080");
    await type("ssh-tunnel-server-port", "3001");
    expect(field("ssh-tunnel-port").value).toBe("8080");
    await type("ssh-tunnel-server-port", "3000");

    // The URL for the port on this PC can be copied.
    expect(document.querySelector("[data-ssh-tunnel-url]")!.textContent).toContain("http://localhost:8080");
    expect(btn("Copy URL")).toBeTruthy();
    await click(btn("Open URL in browser"));
    expect(document.querySelector('[data-testid="ssh-tunnel-dialog"]')).toBeTruthy();
    expect(openUrl).toHaveBeenCalledWith("http://localhost:8080");
    await type("ssh-tunnel-port", "99999");
    expect(document.querySelector("[data-ssh-tunnel-url]")).toBeNull();
    await type("ssh-tunnel-port", "8080");
    await click(byText("Save & connect"));
    expect(calls("ssh_tunnel_start")[0][1]).toEqual({ path: PATH, config: CFG });
    expect(document.querySelector('[data-testid="ssh-tunnel-dialog"]')).toBeNull();
    expect(btn("Disconnect tunnel")).toBeTruthy();
    expect(btn("Edit tunnel settings")).toBeTruthy();
    expect(host.textContent).toContain("Tunnel open");
    expect(host.textContent).toContain("127.0.0.1:8080");
    expect(host.textContent).toContain("localhost:3000");
  });

  it("connects and disconnects with the saved ports, without asking again", async () => {
    status = SAVED;
    await render();
    expect(btn("Set up a tunnel")).toBeNull();
    expect(host.textContent).not.toContain("Tunnel open");
    await click(btn("Connect tunnel"));
    expect(calls("ssh_tunnel_start")[0][1]).toEqual({ path: PATH, config: null });
    expect(host.textContent).toContain("Tunnel open");
    await click(btn("Disconnect tunnel"));
    expect(calls("ssh_tunnel_stop")).toHaveLength(1);
    expect(btn("Connect tunnel")).toBeTruthy();
    expect(host.textContent).not.toContain("Tunnel open");
  });

  it("checks the ports before connecting and keeps what was typed when the server says no", async () => {
    await render();
    await click(btn("Set up a tunnel"));
    await type("ssh-tunnel-server-port", "99999");
    expect(byText("Save & connect")!.disabled).toBe(true);
    expect(document.querySelector("[data-ssh-tunnel-problem]")!.textContent).toContain("1 to 65535");
    await type("ssh-tunnel-server-port", "3000");
    expect(byText("Save & connect")!.disabled).toBe(false);

    // The host is one of the server's own addresses, picked from the app's own list (not a free text box).
    const pick = document.querySelector<HTMLButtonElement>('button[aria-label="Server host"]')!;
    expect(pick.textContent).toContain("localhost");
    await click(pick);
    const items = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    expect(items).toEqual(["localhost", "127.0.0.1"]);
    await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="option"]')][1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); });

    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "ssh_tunnel_start") throw "Port 3000 on this PC is already in use. Choose another one.";
      return status;
    });
    await click(byText("Save & connect"));
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("already in use");
    expect(document.querySelector<HTMLElement>('button[aria-label="Server host"]')!.textContent).toContain("127.0.0.1");
    expect(field("ssh-tunnel-server-port").value).toBe("3000");
    expect(btn("Connect tunnel")).toBeNull();
  });

  it("edits the ports and removes the tunnel from the same box", async () => {
    status = ON;
    await render();
    await click(btn("Edit tunnel settings"));
    expect(field("ssh-tunnel-port").value).toBe("8080");
    expect(byText("Save & reconnect")).toBeTruthy();
    await type("ssh-tunnel-port", "9090");
    await click(byText("Save & reconnect"));
    expect(calls("ssh_tunnel_start")[0][1]).toEqual({ path: PATH, config: { ...CFG, localPort: 9090 } });
    expect(host.textContent).toContain("127.0.0.1:9090");

    await click(btn("Edit tunnel settings"));
    await click(byText("Remove"));
    expect(calls("ssh_tunnel_remove")).toHaveLength(1);
    expect(btn("Set up a tunnel")).toBeTruthy();
    expect(btn("Connect tunnel")).toBeNull();
  });

  it("opens the address in the browser and says what the server refused or why it stopped", async () => {
    status = { ...ON, note: "The server didn't open localhost:3000." };
    await render();
    await click(btn("Open tunnel in browser"));
    expect(openUrl).toHaveBeenCalledWith("http://localhost:8080");
    expect(document.querySelector("[data-ssh-tunnel-note]")!.textContent).toContain("didn't open");

    status = { ...SAVED, phase: "error", running: CFG, error: "The server closed the connection." };
    await act(async () => { changed.forEach((c) => c()); });
    await flush();
    expect(host.querySelector('[data-ssh-tunnel-line="error"]')!.textContent).toContain("The server closed the connection.");
    expect(btn("Connect tunnel")).toBeTruthy();
  });

  it("does nothing while the entry must be saved or the vault is locked", async () => {
    await render(true);
    expect(btn("Set up a tunnel")!.disabled).toBe(true);
    status = SAVED;
    await act(async () => { changed.forEach((c) => c()); });
    await flush();
    expect(btn("Connect tunnel")!.disabled).toBe(true);
    expect(btn("Edit tunnel settings")!.disabled).toBe(true);
  });
});
