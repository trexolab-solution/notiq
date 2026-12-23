// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { SudoInstall } = await import("./SudoInstall");
const button = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Install on server") as HTMLButtonElement;

afterEach(() => { document.body.innerHTML = ""; invoke.mockReset(); });

describe("SudoInstall", () => {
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
    expect(document.querySelector("input[type=checkbox]")).toBeNull();
    expect(button().disabled).toBe(true);
    await type("master-made-up", "current-password");
    await act(async () => { button().click(); });
    expect(invoke).toHaveBeenCalledWith("sudo_install", { path: "a.ssh", password: null, master: "master-made-up", hello: false });
    expect(saved).not.toHaveBeenCalled();
    await act(async () => { root.unmount(); });
  });

  it("never replaces a saved password with a typed one", async () => {
    const saved = vi.fn();
    const root = await render(true, saved);
    await type("another-made-up", "off");
    await type("master-made-up", "current-password");
    await act(async () => { button().click(); });
    expect(saved).not.toHaveBeenCalled();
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
