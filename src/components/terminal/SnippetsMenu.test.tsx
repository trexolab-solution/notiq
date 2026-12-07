// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("../../lib/vault", async (orig) => ({
  ...(await orig<typeof import("../../lib/vault")>()),
  vaultReadFile: vi.fn(async () => ({
    ext: "ssh",
    content: JSON.stringify({ v: 1, kind: "ssh", title: "Web", fields: { snippets: JSON.stringify([{ id: "a", name: "Restart nginx", command: "sudo systemctl restart nginx" }]) }, custom: [] }),
  })),
}));

const { SnippetsMenu } = await import("./SnippetsMenu");
const { writeGlobalSnippets, readGlobalSnippets } = await import("../../lib/snippets");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; localStorage.clear(); });

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const labels = () => [...document.querySelectorAll('[role="option"] button[title="Run (Enter)"] span:first-child')].map((e) => e.textContent);
const key = (k: string, shift = false) => act(async () => {
  document.querySelector<HTMLInputElement>('input[aria-label="Search snippets"]')!
    .dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey: shift, bubbles: true, cancelable: true }));
});

async function render(server = true) {
  const onSend = vi.fn(), onClose = vi.fn();
  await act(async () => { root.render(<SnippetsMenu server={server ? { path: "Vault/Web.nqv", title: "Web" } : undefined} onSend={onSend} onClose={onClose} />); });
  await flush();
  return { onSend, onClose };
}

describe("SnippetsMenu", () => {
  it("lists the server's snippets first, then every server's, and runs or types them from the keyboard", async () => {
    writeGlobalSnippets([{ id: "g", name: "", command: "df -h" }]);
    const { onSend, onClose } = await render();
    expect(labels()).toEqual(["Restart nginx", "df -h"]);
    expect(document.body.textContent).toContain("Every server");
    await key("Enter");
    expect(onSend).toHaveBeenLastCalledWith("sudo systemctl restart nginx", true);
    expect(onClose).toHaveBeenCalled();
    await key("ArrowDown");
    await key("Enter", true);                                       // Shift+Enter: typed, not run
    expect(onSend).toHaveBeenLastCalledWith("df -h", false);
  });

  it("filters, and edits the snippets for every server in place", async () => {
    await render(false);
    expect(labels()).toEqual([]);
    expect(document.body.textContent).toContain("No snippets yet");
    await act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Every server's snippets"))!.click(); });
    await act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent === "Add snippet")!.click(); });
    const area = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Snippet 1 command"]')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(area, "uptime");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(readGlobalSnippets().map((s) => s.command)).toEqual(["uptime"]);
  });
});
