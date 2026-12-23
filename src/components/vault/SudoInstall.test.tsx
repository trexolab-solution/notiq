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
  it("asks for the agent's user and the promise, warns about one account, and leaves a saved password to the app", async () => {
    invoke.mockResolvedValue("Installed.");
    const installed = vi.fn();
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () => { root.render(<SudoInstall path="a.ssh" login="alpha" passwordSaved onInstalled={installed} />); });
    const user = document.querySelector("input[spellcheck=false]") as HTMLInputElement;
    const type = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(user, value);
      user.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await type("alpha");
    expect(document.body.textContent).toContain("take the password");
    await type("agent");
    expect(document.body.textContent).not.toContain("take the password");
    expect(button().disabled).toBe(true);
    await act(async () => { (document.querySelector("input[type=checkbox]") as HTMLInputElement).click(); });
    await act(async () => { button().click(); });
    expect(invoke).toHaveBeenCalledWith("sudo_install", { path: "a.ssh", agent: "agent", password: null });
    expect(installed).toHaveBeenCalled();
    await act(async () => { root.unmount(); });
  });
});
