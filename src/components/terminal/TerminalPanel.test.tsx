// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { StrictMode, act } from "react";
import { createRoot } from "react-dom/client";
import { requestSshSession } from "../../lib/sshTerminalRequest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("./TerminalInstance", () => ({ TerminalInstance: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { TerminalPanel } = await import("./TerminalPanel");

describe("TerminalPanel", () => {
  it("opens only the server's tab when a saved server opened the panel", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    requestSshSession({ path: "v/a.nqv", auth: "key", title: "Alpha" });
    await act(async () => {
      root.render(<StrictMode><TerminalPanel isOpen onClose={() => {}} layout="horizontal" onToggleLayout={() => {}} /></StrictMode>);
    });
    const tabs = host.querySelector(".terminal-tabs")!;
    expect(tabs.textContent).toContain("Alpha");
    expect(tabs.textContent).not.toContain("Shell");
    await act(async () => { root.unmount(); });
  });
});
