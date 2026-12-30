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
const NEVER: Status = { saved: [], lastConnected: null, phase: null, running: [], error: null, notes: [] };
const SAVED: Status = { ...NEVER, saved: [CFG], lastConnected: 1 };
const ON: Status = { ...SAVED, phase: "on", running: [CFG], notes: [null] };

function Harness({ blocked = false }: { blocked?: boolean }) {
  const tunnel = useSshTunnel(PATH, true);
  return (
    <div>
      <TunnelButtons path={PATH} tunnel={tunnel} blocked={blocked} why={blocked ? "Save this entry (Ctrl+S) first." : null} />
      <TunnelLine path={PATH} tunnel={tunnel} />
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
  invoke.mockImplementation(async (cmd: string, args: { config?: (typeof CFG)[] | null; only?: number[] }) => {
    if (cmd === "ssh_tunnel_save") status = { ...status, saved: args.config! };
    if (cmd === "ssh_tunnel_start") {
      const cfg = args.config ?? status.saved;
      const running = [...status.running, ...cfg.filter(c => !args.only || args.only.includes(c.localPort))];
      status = { saved: cfg, lastConnected: 2, phase: "on", running, error: null, notes: running.map(() => null) };
    }
    if (cmd === "ssh_tunnel_stop") status = { ...status, phase: null, running: [], notes: [] };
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
    expect(byText("Save & connect (1)")!.disabled).toBe(true);

    // The port on this PC follows the server's until it is typed.
    await type("ssh-tunnel-server-port", "3000");
    expect(field("ssh-tunnel-port").value).toBe("3000");
    await type("ssh-tunnel-port", "8080");
    await type("ssh-tunnel-server-port", "3001");
    expect(field("ssh-tunnel-port").value).toBe("8080");
    await type("ssh-tunnel-server-port", "3000");

    // The URL for the port on this PC can be copied or opened (only while the port is valid).
    expect(btn("Copy URL")!.disabled).toBe(false);
    await click(btn("Open URL in browser"));
    expect(openUrl).toHaveBeenCalledWith("http://localhost:8080");
    expect(document.querySelector('[data-testid="ssh-tunnel-dialog"]')).toBeTruthy();
    await type("ssh-tunnel-port", "99999");
    expect(btn("Copy URL")!.disabled).toBe(true);
    await type("ssh-tunnel-port", "8080");
    await click(byText("Save & connect (1)"));
    expect(calls("ssh_tunnel_start")[0][1]).toEqual({ path: PATH, config: [CFG], keepOnLock: true });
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
    expect(calls("ssh_tunnel_start")[0][1]).toEqual({ path: PATH, config: null, keepOnLock: null });
    expect(host.textContent).toContain("Tunnel open");
    await click(btn("Disconnect tunnel"));
    expect(calls("ssh_tunnel_stop")).toHaveLength(1);
    expect(btn("Connect tunnel")).toBeTruthy();
    expect(host.textContent).not.toContain("Tunnel open");
  });

  it("lets the tunnel stay open after the vault locks (the default) or close with the lock, set in the same box", async () => {
    await render();
    await click(btn("Set up a tunnel"));
    const sw = () => btn("Keep open when the vault locks")!;
    expect(sw().getAttribute("aria-checked")).toBe("true");
    await type("ssh-tunnel-server-port", "3000");
    await click(sw());
    expect(sw().getAttribute("aria-checked")).toBe("false");
    await click(byText("Save & connect (1)"));
    expect(calls("ssh_tunnel_start")[0][1]).toEqual({ path: PATH, config: [{ localPort: 3000, host: "localhost", port: 3000 }], keepOnLock: false });
  });

  it("checks the ports before connecting and keeps what was typed when the server says no", async () => {
    await render();
    await click(btn("Set up a tunnel"));
    await type("ssh-tunnel-server-port", "99999");
    expect(byText("Save & connect (1)")!.disabled).toBe(true);
    expect(document.querySelector("[data-ssh-tunnel-problem]")!.textContent).toContain("1 to 65535");
    await type("ssh-tunnel-server-port", "3000");
    expect(byText("Save & connect (1)")!.disabled).toBe(false);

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
    await click(byText("Save & connect (1)"));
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
    expect(byText("Save & connect (0)")!.disabled).toBe(true);
    await type("ssh-tunnel-port", "9090");
    await click(byText("Save only"));
    expect(calls("ssh_tunnel_save")[0][1]).toEqual({ path: PATH, config: [{ ...CFG, localPort: 9090 }], keepOnLock: true });
    expect(calls("ssh_tunnel_start")).toHaveLength(0);
    expect(host.textContent).toContain("127.0.0.1:8080");

    await click(btn("Edit tunnel settings"));
    await click(byText("Remove"));
    expect(calls("ssh_tunnel_remove")).toHaveLength(1);
    expect(btn("Set up a tunnel")).toBeTruthy();
    expect(btn("Connect tunnel")).toBeNull();
  });

  it("opens the address in the browser and says what the server refused or why it stopped", async () => {
    status = { ...ON, notes: ["The server didn't open localhost:3000."] };
    await render();
    await click(btn("Open tunnel in browser"));
    expect(openUrl).toHaveBeenCalledWith("http://localhost:8080");
    expect(document.querySelector("[data-ssh-tunnel-note]")!.textContent).toContain("didn't open");

    status = { ...SAVED, phase: "error", running: [CFG], error: "The server closed the connection." };
    await act(async () => { changed.forEach((c) => c()); });
    await flush();
    expect(host.querySelector('[data-ssh-tunnel-line="error"]')!.textContent).toContain("The server closed the connection.");
    expect(btn("Connect tunnel")).toBeTruthy();
  });

  it("sets up several tunnels at once, each with its own ports, and checks them together", async () => {
    await render();
    await click(btn("Set up a tunnel"));
    await type("ssh-tunnel-server-port", "4630");
    await click(byText("Add tunnel"));
    expect(document.querySelectorAll("[data-ssh-tunnel-form-row]")).toHaveLength(2);
    await type("ssh-tunnel-server-port-2", "4631");
    expect(field("ssh-tunnel-port-2").value).toBe("4631");
    // The same port on this PC twice cannot work.
    await type("ssh-tunnel-port-2", "4630");
    expect(byText("Save & connect (2)")!.disabled).toBe(true);
    expect(document.querySelector("[data-ssh-tunnel-problem]")!.textContent).toContain("used by two tunnels");
    await type("ssh-tunnel-port-2", "4631");
    expect(byText("Save & connect (2)")!.disabled).toBe(false);

    await click(byText("Save & connect (2)"));
    expect(calls("ssh_tunnel_start")[0][1]).toEqual({
      keepOnLock: true,
      path: PATH,
      config: [{ localPort: 4630, host: "localhost", port: 4630 }, { localPort: 4631, host: "localhost", port: 4631 }],
    });
    expect(host.textContent).toContain("2 tunnels open");
    expect(host.textContent).toContain("127.0.0.1:4631");
    // One button for all of them.
    expect(btn("Disconnect tunnel")).toBeTruthy();
    await click(btn("Edit tunnel settings"));
    expect(document.querySelectorAll("[data-ssh-tunnel-form-row]")).toHaveLength(2);
    await click(btn("Remove tunnel 2"));
    expect(document.querySelectorAll("[data-ssh-tunnel-form-row]")).toHaveLength(1);
    expect(btn("Remove tunnel 1")!.disabled).toBe(true); // the only one cannot be removed (Remove in the footer forgets them all)
  });

  it("adds only the new row, preserving the running port and leaving saved offline ports alone", async () => {
    const offline = { ...CFG, localPort: 3306 };
    status = { ...ON, saved: [CFG, offline] };
    await render();
    await click(btn("Edit tunnel settings"));
    const check = (i: number) => document.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="Connect tunnel ${i}"]`)!;
    expect(check(1).disabled).toBe(true);
    expect(check(2).getAttribute("aria-checked")).toBe("false");
    await click(byText("Add tunnel"));
    const icons = Array.from(document.querySelectorAll<HTMLElement>('[data-ssh-tunnel-form-row] [role="img"]'));
    expect(icons.map(icon => icon.getAttribute("aria-label"))).toEqual(["Connected", "Offline", "New tunnel"]);
    expect(icons.every(icon => icon.querySelector("svg") && !icon.textContent && icon.tabIndex === 0)).toBe(true);
    expect(check(3).getAttribute("aria-checked")).toBe("true");
    await type("ssh-tunnel-server-port-3", "5432");
    await click(byText("Select all"));
    expect(check(1).getAttribute("aria-checked")).toBe("false");
    expect(byText("Save & connect (2)")).toBeTruthy();
    await click(check(2));
    await click(byText("Save & connect (1)"));
    const added = { localPort: 5432, port: 5432, host: "localhost" };
    expect(calls("ssh_tunnel_start")[0][1]).toEqual({ path: PATH, config: [CFG, offline, added], keepOnLock: true, only: [5432] });
    expect(calls("ssh_tunnel_stop")).toHaveLength(0);
    expect(status.running).toEqual([CFG, added]);
  });

  it("saves a new checked tunnel without starting anything", async () => {
    await render();
    await click(btn("Set up a tunnel"));
    await type("ssh-tunnel-server-port", "5432");
    await click(byText("Save only"));
    expect(calls("ssh_tunnel_save")).toHaveLength(1);
    expect(calls("ssh_tunnel_start")).toHaveLength(0);
    expect(btn("Connect tunnel")).toBeTruthy();
  });

  it("asks which of several saved tunnels to open, and starts only those", async () => {
    const two = { localPort: 8081, host: "localhost", port: 3001 };
    status = { ...NEVER, saved: [CFG, two], lastConnected: 1 };
    invoke.mockImplementation(async (cmd: string, args: { only?: number[] }) => {
      if (cmd === "ssh_tunnel_start") {
        const run = status.saved.filter((c) => !args.only || args.only.includes(c.localPort));
        status = { ...status, phase: "on", running: run, notes: run.map(() => null) };
      }
      return status;
    });
    await render();
    await click(btn("Connect tunnel"));
    expect(calls("ssh_tunnel_start")).toHaveLength(0); // asked first, nothing opened yet
    expect(document.querySelector('[data-testid="ssh-tunnel-picker"]')).toBeTruthy();
    await click(btn("Open port 8081"));
    await click(byText("Connect 1 tunnel"));
    expect(calls("ssh_tunnel_start")[0][1]).toEqual({ path: PATH, config: null, keepOnLock: null, only: [8080] });
    expect(host.textContent).toContain("Tunnel open");
    expect(host.textContent).not.toContain("127.0.0.1:8081");
  });

  it("says which of the tunnels the server refused", async () => {
    status = { ...ON, saved: [CFG, { localPort: 8081, host: "localhost", port: 3001 }], running: [CFG, { localPort: 8081, host: "localhost", port: 3001 }],
               notes: [null, "The server didn't open localhost:3001."] };
    await render();
    const rows = document.querySelectorAll("[data-ssh-tunnel-row]");
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector("[data-ssh-tunnel-note]")).toBeNull();
    expect(rows[1].querySelector("[data-ssh-tunnel-note]")!.textContent).toContain("3001");
  });

  it("closes one running tunnel from its row and leaves the others open", async () => {
    const two = [CFG, { localPort: 8081, host: "localhost", port: 3001 }];
    status = { ...ON, saved: two, running: two, notes: [null, null] };
    invoke.mockImplementation(async (cmd: string, args: { localPort?: number }) => {
      if (cmd === "ssh_tunnel_close_one") {
        const left = status.running.filter((c) => c.localPort !== args.localPort);
        status = { ...status, running: left, notes: left.map(() => null), phase: left.length ? "on" : null };
      }
      return status;
    });
    await render();
    expect(host.textContent).toContain("2 tunnels open");
    await click(btn("Close tunnel 1"));
    expect(calls("ssh_tunnel_close_one")[0][1]).toEqual({ path: PATH, localPort: 8080 });
    expect(host.textContent).not.toContain("127.0.0.1:8080");
    expect(host.textContent).toContain("Tunnel open");
    expect(host.textContent).toContain("127.0.0.1:8081");
    await click(btn("Close tunnel"));
    expect(host.textContent).not.toContain("Tunnel open");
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
