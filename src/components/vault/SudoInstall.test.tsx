// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { readFileSync } from "node:fs";
import { createRoot } from "react-dom/client";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { SudoInstall } = await import("./SudoInstall");
const { AGENT_NOTE } = await import("../../lib/sudo");
const button = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Install on server") as HTMLButtonElement;

afterEach(() => { document.body.innerHTML = ""; invoke.mockReset(); });

describe("SudoInstall", () => {
  it("shows the very text the installer writes", () => {
    const script = readFileSync("sudo-helper/install.sh", "utf8").replace(/\r\n/g, "\n");
    expect(script).toContain(`<<'NOTE'\n${AGENT_NOTE}\nNOTE\n`);
  });

  const render = async (passwordSaved: boolean, saved: () => void) => {
    invoke.mockImplementation(async (cmd: string) => (cmd === "sudo_install" ? "Installed." : undefined));
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoInstall path="a.ssh" login="alpha" passwordSaved={passwordSaved} onSavePassword={saved} onInstalled={() => {}} />); });
    return root;
  };
  const type = async (value: string, autocomplete: string) => act(async () => {
    const into = document.querySelector(`input[autocomplete=${autocomplete}]`) as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(into, value);
    into.dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("needs only the master password where the entry has a password", async () => {
    const saved = vi.fn();
    const root = await render(true, saved);
    expect(document.querySelectorAll("input[type=checkbox]").length).toBe(1); // only the note for agents
    // A saved password is used as it is: there is no box for another one.
    expect(document.querySelector("input[autocomplete=off]")).toBeNull();
    expect(button().disabled).toBe(true);
    await type("master-made-up", "current-password");
    await act(async () => { button().click(); });
    expect(invoke).toHaveBeenCalledWith("sudo_install", { path: "a.ssh", password: null, master: "master-made-up", hello: false, tell: true });
    expect(saved).not.toHaveBeenCalled();
    await act(async () => { root.unmount(); });
  });

  it("shows the outcome instead of the form, a warning once, and a failure beside the form", async () => {
    invoke.mockImplementation(async () => "Warning: alpha can use sudo.\nWarning: alpha can use sudo.\nInstalled.");
    let root = createRoot(document.body.appendChild(document.createElement("div")));
    const show = async () => {
      await act(async () => { root.render(<SudoInstall path="a.ssh" login="alpha" passwordSaved onSavePassword={() => {}} onInstalled={() => {}} />); });
      await type("master-made-up", "current-password");
      await act(async () => { button().click(); });
    };
    await show();
    expect(document.body.textContent).toContain("Helper installed for alpha.");
    expect(document.querySelectorAll("p").length).toBe(1);
    expect(document.querySelector("input")).toBeNull();
    await act(async () => { root.unmount(); });
    document.body.innerHTML = "";

    invoke.mockImplementation(async () => { throw "The server answered with an error.\nsha256sum: FAILED"; });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await show();
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Not installed.");
    expect(button()).toBeDefined();
    await act(async () => { root.unmount(); });
  });

  it("takes the helper off with the same proof", async () => {
    invoke.mockImplementation(async () => "Removed.");
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoInstall remove path="a.ssh" login="alpha" passwordSaved onSavePassword={() => {}} onInstalled={() => {}} />); });
    await type("master-made-up", "current-password");
    const go = [...document.querySelectorAll("button")].find((b) => b.textContent === "Remove from server") as HTMLButtonElement;
    await act(async () => { go.click(); });
    expect(invoke).toHaveBeenCalledWith("sudo_remove", { path: "a.ssh", password: null, master: "master-made-up", hello: false, forget: false });
    await act(async () => { root.unmount(); });
  });

  it("asks for a missing password and keeps it in the entry unless unticked", async () => {
    for (const keep of [true, false]) {
      const saved = vi.fn();
      const root = await render(false, saved);
      await type("made-up-sudo", "off");
      await type("master-made-up", "current-password");
      if (!keep) await act(async () => { (document.querySelector("input[type=checkbox]") as HTMLInputElement).click(); });
      await act(async () => { button().click(); });
      expect(saved.mock.calls).toEqual(keep ? [["made-up-sudo"]] : []);
      await act(async () => { root.unmount(); });
      document.body.innerHTML = "";
    }
  });
});
