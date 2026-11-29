// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = new Map<string, (e: { payload: unknown }) => void>();
const emitTo = vi.fn(async () => {});
const off = vi.fn();
const win = { show: vi.fn(async () => {}), unminimize: vi.fn(async () => {}), setFocus: vi.fn(async () => {}) };
vi.mock("@tauri-apps/api/event", () => ({
  emitTo: (...a: unknown[]) => emitTo(...(a as [])),
  listen: vi.fn(async (name: string, h: (e: { payload: unknown }) => void) => { handlers.set(name, h); return off; }),
}));
vi.mock("./tauriWindow", () => ({ appWin: win }));
vi.mock("./toast", () => ({ toast: { error: vi.fn() } }));

const { initTerminalRequests, openTerminalInMainWindow, OPEN_TERMINAL_EVENT } = await import("./terminalFromFiles");
const { takePendingSsh } = await import("./sshTerminalRequest");
const tick = () => new Promise((r) => setTimeout(r, 0));
const arrive = (payload: unknown) => handlers.get(OPEN_TERMINAL_EVENT)!({ payload });

beforeEach(() => { vi.clearAllMocks(); handlers.clear(); takePendingSsh(); });

describe("the terminal for a file manager in its own window", () => {
  it("sends only the entry's path, the sign-in method and the title to the main window", () => {
    openTerminalInMainWindow({ path: "C:/v/web.nqv", auth: "key", title: "Web", extra: "no" } as never);
    expect(emitTo).toHaveBeenCalledWith("main", OPEN_TERMINAL_EVENT, { path: "C:/v/web.nqv", auth: "key", title: "Web" });
  });

  it("the main window opens that session and comes to the front", async () => {
    const stop = initTerminalRequests();
    await tick();
    arrive({ path: "C:/v/web.nqv", auth: "password", title: "Web" });
    await tick();
    expect(takePendingSsh()).toEqual({ path: "C:/v/web.nqv", auth: "password", title: "Web" });
    expect(win.show).toHaveBeenCalled();
    expect(win.unminimize).toHaveBeenCalled();
    expect(win.setFocus).toHaveBeenCalled();
    stop();
    expect(off).toHaveBeenCalled();
  });

  it("ignores a request that isn't a saved server with a known sign-in", async () => {
    initTerminalRequests();
    await tick();
    for (const bad of [null, {}, { path: "", auth: "key" }, { path: "C:/v/a.nqv", auth: "shell" }, { path: 5, auth: "key" }]) arrive(bad);
    await tick();
    expect(takePendingSsh()).toBeNull();
    expect(win.show).not.toHaveBeenCalled();
  });
});
