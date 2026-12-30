// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const invoke = vi.fn();
const pickSave = vi.fn();
const pickOpen = vi.fn(async (..._a: unknown[]): Promise<string | string[] | null> => null);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
const heard = new Map<string, (e: unknown) => void>();
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async (name: string, h: (e: unknown) => void) => { heard.set(name, h); return () => {}; }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...a: unknown[]) => pickOpen(...a), save: (...a: unknown[]) => pickSave(...a) }));
vi.mock("../../lib/toast", () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));
vi.mock("../../lib/monacoWorkers", () => ({
  default: (p: { value: string; onChange: (v: string) => void }) => (
    <textarea data-testid="editor" value={p.value} onChange={(e) => p.onChange(e.target.value)} />
  ),
}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn(async () => {}) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { RemoteFilesPanel } = await import("./RemoteFilesPanel");
const { toast } = await import("../../lib/toast");
const { useVaultStore } = await import("../../store/vaultStore");

const entry = (name: string, kind: "dir" | "file", size = 0) => ({ name, kind, link: false, size, mtime: 1_700_000_000, mode: 0o644 });
const TREE: Record<string, ReturnType<typeof entry>[]> = {
  "/home/alice": [entry("notes.txt", "file", 2048), entry("projects", "dir"), entry(".bashrc", "file", 10)],
  "/home/alice/projects": [entry("app.log", "file", 5)],
};

let osClipboard: string[] = [];   // what the system clipboard holds (files copied in File Explorer)
let host: HTMLDivElement;
let root: Root;
const target = { path: "C:/v/web.nqv", auth: "password" as const, title: "web" };

function fakeServer() {
  invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
    switch (cmd) {
      case "sftp_open": return { title: "Web server", home: "/home/alice" };
      case "sftp_list": {
        const path = args.path as string;
        if (!(path in TREE)) throw "That file or folder doesn't exist.";
        return { path, entries: TREE[path] };
      }
      case "sftp_download": return 2048;
      case "sftp_upload": return 7;
      case "sftp_move": return args.to;
      case "sftp_copy": return args.to;
      case "clipboard_files": return osClipboard;
      case "clipboard_stash": return `C:/Temp/notiq-paste/abc/${args.name}`;
      case "sftp_read": return { data: btoa("hello"), mtime: 1_700_000_000 };
      case "sftp_write": return 1_700_000_001;
      case "sftp_remove": return undefined;
      case "local_list": return { path: "C:/work", parent: "C:/", entries: [{ name: "site", kind: "dir", size: 0, mtime: 1, hidden: false }, { name: "a.txt", kind: "file", size: 3, mtime: 1, hidden: false }] };
      case "local_roots": return ["C:/"];
      default: return undefined;
    }
  });
}

async function show() {
  await act(async () => { root.render(<RemoteFilesPanel target={target} />); });
  // The connection and the first listing take a few ticks: wait for the rows (a slow machine needs more than one).
  for (let i = 0; i < 40 && !document.querySelector("[data-remote-rows] [role=row]"); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
}

const rows = () => [...document.querySelectorAll<HTMLElement>("[data-remote-rows] [role=row]")];
const names = () => rows().map((r) => r.dataset.name);
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); };
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim().startsWith(label) || b.getAttribute("aria-label") === label)!;

beforeEach(() => {
  osClipboard = [];
  useVaultStore.setState({ exists: true, unlocked: true });
  pickOpen.mockReset(); pickOpen.mockResolvedValue(null);
  invoke.mockReset(); pickSave.mockReset(); vi.mocked(toast.error).mockReset();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("RemoteFilesPanel", () => {
  it("signs in with the saved entry and lists the home folder, folders first, dot files hidden", async () => {
    fakeServer();
    await show();
    expect(invoke).toHaveBeenCalledWith("sftp_open", expect.objectContaining({ path: "C:/v/web.nqv", auth: "password" }));
    expect(names()).toEqual(["projects", "notes.txt"]);
    expect(document.querySelector("[data-testid=remote-files]")!.getAttribute("aria-label")).toBe("Files on Web server");
    await click(button("Show dot files"));
    expect(names()).toEqual(["projects", ".bashrc", "notes.txt"]);
  });

  it("opens a folder on double-click and goes back up", async () => {
    fakeServer();
    await show();
    await act(async () => { rows()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    expect(invoke).toHaveBeenCalledWith("sftp_list", expect.objectContaining({ path: "/home/alice/projects" }));
    expect(names()).toEqual(["app.log"]);
    await click(button("Up one folder"));
    expect(names()).toEqual(["projects", "notes.txt"]);
  });

  it("downloads the selected file to the chosen place and shows it as done", async () => {
    fakeServer();
    pickSave.mockResolvedValue("C:/Users/me/notes.txt");
    await show();
    await click(rows()[1]); // notes.txt
    await click(button("Download"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(invoke).toHaveBeenCalledWith("sftp_download", expect.objectContaining({
      remote: "/home/alice/notes.txt", local: "C:/Users/me/notes.txt", overwrite: false,
    }));
    expect(document.querySelector("[aria-label=Transfers]")!.textContent).toContain("complete");
  });

  it("moves a deleted file to the server's Trash without a question", async () => {
    fakeServer();
    await show();
    await click(rows()[1]);
    await click(button("Delete"));
    expect(invoke).toHaveBeenCalledWith("sftp_trash", expect.objectContaining({ path: "/home/alice/notes.txt" }));
    expect(invoke).not.toHaveBeenCalledWith("sftp_remove", expect.anything());
    expect(document.body.textContent).not.toContain("permanently");
  });

  it("shows this PC beside the server: upload from it, and download the server's selection into it", async () => {
    fakeServer();
    await show();
    expect(document.querySelector("[data-local-pane]")).toBeNull();
    await click(button("Show this PC beside the server"));
    await settle();
    const pane = document.querySelector<HTMLElement>("[data-local-pane]")!;
    expect(pane.textContent).toContain("a.txt");
    expect(JSON.parse(localStorage.getItem("pref:filesPrefs") ?? "{}").dualPane).toBe(true);
    // Upload what is picked here.
    await click(pane.querySelector<HTMLElement>('[data-local-name="a.txt"]')!);
    await click(button("Upload the selected items to the server's open folder"));
    await settle();
    expect(invoke).toHaveBeenCalledWith("sftp_upload", expect.objectContaining({ local: "C:/work/a.txt", remote: "/home/alice/a.txt" }));
    // Download the server's selection into this PC's folder: no dialog, each item as itself.
    await click(rows()[1]);
    await click(button("Download the server's selected items into this folder"));
    await settle();
    expect(invoke).toHaveBeenCalledWith("sftp_download", expect.objectContaining({ remote: "/home/alice/notes.txt", local: "C:/work/notes.txt" }));
    expect(pickSave).not.toHaveBeenCalled();
    localStorage.removeItem("pref:filesPrefs");
  });

  it("shows a skeleton of the list while a slow folder loads, and none for a fast one", async () => {
    fakeServer();
    await show();
    const base = invoke.getMockImplementation()!;
    let finish!: () => void;
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "sftp_list") await new Promise<void>((r) => { finish = r; });
      return base(cmd, args);
    });
    await click(button("Refresh"));
    expect(document.querySelector("[data-remote-skeleton]")).toBeNull();      // not for the first moment
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(document.querySelector("[data-remote-skeleton]")).toBeTruthy();
    await act(async () => { finish(); await new Promise((r) => setTimeout(r, 20)); });
    expect(document.querySelector("[data-remote-skeleton]")).toBeNull();
    expect(rows().length).toBeGreaterThan(0);
  });

  it("makes a copied path's item glow for a moment", async () => {
    fakeServer();
    await show();
    const row = rows()[1];
    await act(async () => { row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 })); });
    await click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent?.includes("Copy path"))!);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(document.querySelector(`[data-name="${row.dataset.name}"]`)!.className).toContain("rf-flash");
  });

  it("shows that a delete is in progress until the server has answered", async () => {
    fakeServer();
    const base = invoke.getMockImplementation()!;
    let finish!: () => void;
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "sftp_trash") { await new Promise<void>((r) => { finish = r; }); return undefined; }
      return base(cmd, args);
    });
    await show();
    await click(rows()[1]);
    await click(button("Delete"));
    expect([...document.querySelectorAll('[role="status"]')].some((s) => s.textContent?.includes("Moving “notes.txt” to the Trash…"))).toBe(true);
    expect(document.querySelector('[role="status"] .animate-spin')).toBeTruthy();
    expect(document.querySelector('[data-testid="remote-list"]')!.getAttribute("aria-busy")).toBe("true");
    // The item being deleted fades out with a red wash; the rest of the list stays as it is.
    const row = document.querySelector<HTMLElement>('[data-name="notes.txt"]')!;
    expect(row.className).toContain("rf-pending");
    expect(row.getAttribute("aria-busy")).toBe("true");
    expect(document.querySelector('[data-testid="remote-list"]')!.className).not.toContain("opacity-55");
    await act(async () => { finish(); await new Promise((r) => setTimeout(r, 20)); });
    expect([...document.querySelectorAll('[role="status"]')].some((s) => s.textContent?.includes("Moving"))).toBe(false);
    expect(document.querySelector(".rf-pending")).toBeNull();
  });

  it("with the Trash turned off, asks before deleting for good and then removes the file", async () => {
    localStorage.setItem("pref:filesPrefs", JSON.stringify({ useTrash: false }));
    try {
      fakeServer();
      await show();
      await click(rows()[1]);
      await click(button("Delete"));
      expect(invoke).not.toHaveBeenCalledWith("sftp_remove", expect.anything());
      expect(document.body.textContent).toContain("Delete file \u201cnotes.txt\u201d?");
      await click([...document.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent?.trim() === "Delete permanently").pop()!);
      expect(invoke).toHaveBeenCalledWith("sftp_remove", expect.objectContaining({ path: "/home/alice/notes.txt" }));
      expect(invoke).not.toHaveBeenCalledWith("sftp_trash", expect.anything());
    } finally { localStorage.removeItem("pref:filesPrefs"); }
  });

  it("lists the Trash and restores an item from it", async () => {
    fakeServer();
    const base = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "sftp_trash_list") return [{ id: "old.txt", original: "/home/alice/old.txt", deleted: 1_700_000_000, kind: "file", size: 12 }];
      return base(cmd, args);
    });
    await show();
    // The button already shows that the Trash holds something (a count badge), before it is opened.
    expect(button("Trash").parentElement!.textContent).toContain("1");
    await click(button("Trash"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(document.body.textContent).toContain("/home/alice/old.txt");
    await click(button("Restore old.txt"));
    expect(invoke).toHaveBeenCalledWith("sftp_trash_restore", expect.objectContaining({ item: "old.txt" }));
  });

  it("keeps an open Trash up to date when a file is deleted, and can be reloaded by hand", async () => {
    fakeServer();
    const base = invoke.getMockImplementation()!;
    const trashed: { id: string; original: string; deleted: number; kind: string; size: number }[] = [];
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "sftp_trash_list") return [...trashed];
      if (cmd === "sftp_trash") { trashed.push({ id: "notes.txt", original: String(args.path), deleted: 1_700_000_000, kind: "file", size: 3 }); return undefined; }
      return base(cmd, args);
    });
    await show();
    await click(button("Trash"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(document.body.textContent).toContain("The Trash is empty");
    // Deleting a file in the folder beside the open sheet shows it there without closing and reopening.
    await click(rows()[1]);
    await click(button("Delete"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(document.body.textContent).toContain("/home/alice/notes.txt");
    // Something changed on the server meanwhile: the reload button reads it again.
    trashed.push({ id: "late.txt", original: "/home/alice/late.txt", deleted: 1_700_000_100, kind: "file", size: 1 });
    await click(button("Reload the Trash"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(document.body.textContent).toContain("/home/alice/late.txt");
  });

  it("explains a failed connection and can try again", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "sftp_open") throw "This server isn't a trusted host yet. Open it in the terminal once.";
      return undefined;
    });
    await show();
    expect(document.body.textContent).toContain("isn't a trusted host yet");
    expect(button("Try again")).toBeTruthy();
    fakeServer();
    await click(button("Try again"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(names()).toEqual(["projects", "notes.txt"]);
  });

  it("asks about a server that isn't trusted yet, and signs in with exactly the approved key", async () => {
    const key = { host: "srv.example.com", port: 22, alg: "ssh-ed25519", fp: "SHA256:abc123" };
    const refuse = async (cmd: string) => {
      if (cmd === "sftp_open") throw `unknown_host:${JSON.stringify(key)}`;
      return undefined;
    };
    invoke.mockImplementation(refuse);
    await show();
    expect(document.body.textContent).toContain("Trust this server?");
    expect(document.body.textContent).toContain("SHA256:abc123");
    expect(document.body.textContent).toContain("ssh_host_ed25519_key.pub");
    expect(document.body.textContent).not.toContain("unknown_host");
    // Nothing is trusted until the button is pressed.
    expect(invoke.mock.calls.filter((c) => c[0] === "sftp_open").every((c) => (c[1] as { trust: unknown }).trust === null)).toBe(true);

    await click(button("Don't trust"));
    expect(document.body.textContent).toContain("nothing was sent to it");
    await click(button("Try again"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(document.body.textContent).toContain("Trust this server?");

    fakeServer();
    await click(button("Trust and connect"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(invoke).toHaveBeenCalledWith("sftp_open", expect.objectContaining({ trust: key }));
    expect(names()).toEqual(["projects", "notes.txt"]);
  });

  it("leaves every key to the editor while a file is open", async () => {
    fakeServer();
    await show();
    const row = [...document.querySelectorAll<HTMLElement>("[data-testid='remote-files'] *")].find((e) => e.children.length === 0 && e.textContent === "notes.txt")!;
    await act(async () => { row.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); await new Promise((r) => setTimeout(r, 0)); });
    const viewer = document.querySelector<HTMLElement>('[aria-label="Viewing notes.txt"]')!;
    expect(viewer).toBeTruthy();
    // What Monaco types into: not an input or a textarea.
    const surface = document.createElement("div");
    viewer.appendChild(surface);
    const calls = invoke.mock.calls.length;
    for (const init of [{ key: "Enter" }, { key: "v", ctrlKey: true }, { key: "a", ctrlKey: true }, { key: "x", ctrlKey: true }, { key: "Delete" }, { key: "Backspace" }, { key: "F2" }]) {
      const ev = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
      await act(async () => { surface.dispatchEvent(ev); });
      expect(ev.defaultPrevented, JSON.stringify(init)).toBe(false);
    }
    expect(invoke.mock.calls.length).toBe(calls);
  });

  it("clears the filter with its own button, which shows only while there is text", async () => {
    fakeServer();
    await show();
    const box = () => document.querySelector<HTMLInputElement>('input[aria-label="Filter files"]')!;
    expect(button("Clear filter")).toBeFalsy();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(), "notes");
      box().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(names()).toEqual(["notes.txt"]);
    await click(button("Clear filter"));
    expect(box().value).toBe("");
    expect(names()).toEqual(["projects", "notes.txt"]);
    expect(document.activeElement).toBe(box());
  });

  it("closes the connection when the panel goes away", async () => {

    fakeServer();
    await show();
    await act(async () => root.unmount());
    expect(invoke).toHaveBeenCalledWith("sftp_close", expect.anything());
    root = createRoot(host); // so afterEach can unmount
  });

  it("right-click selects the row and offers the file actions", async () => {
    fakeServer();
    await show();
    await act(async () => { rows()[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); });
    const labels = [...document.querySelectorAll("[role=menu] button, [role=menuitem]")].map((b) => b.textContent?.trim());
    for (const want of ["Open / edit", "Download…", "Rename…", "Copy path", "Move to Trash", "Delete permanently…"]) {
      expect(labels.some((l) => l?.startsWith(want))).toBe(true);
    }
    expect(rows()[1].getAttribute("aria-selected")).toBe("true");
  });

  it("opens a text file in the editor and saves the change back with the modified time it was opened with", async () => {
    fakeServer();
    await show();
    await act(async () => { rows()[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(invoke).toHaveBeenCalledWith("sftp_read", expect.objectContaining({ path: "/home/alice/notes.txt" }));
    const ed = document.querySelector<HTMLTextAreaElement>("[data-testid=editor]")!;
    expect(ed.value).toBe("hello");
    expect(button("Save").disabled).toBe(true);
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => { set.call(ed, "hello world"); ed.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(button("Save").disabled).toBe(false);
    await click(button("Save"));
    expect(invoke).toHaveBeenCalledWith("sftp_write", expect.objectContaining({ path: "/home/alice/notes.txt", text: "hello world", expect: 1_700_000_000, force: false }));
  });

  it("goes back and forward through the folders visited", async () => {
    fakeServer();
    await show();
    expect(button("Back").disabled).toBe(true);
    await act(async () => { rows()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    expect(names()).toEqual(["app.log"]);
    expect(button("Back").disabled).toBe(false);
    await click(button("Back"));
    expect(names()).toEqual(["projects", "notes.txt"]);
    expect(button("Forward").disabled).toBe(false);
    await click(button("Forward"));
    expect(names()).toEqual(["app.log"]);
  });

  /** Drags the selected b.txt and c.txt (grabbing b.txt) onto a folder row, or onto the ".." row, with real pointer events. */
  async function dragSelectedTo(target: "projects" | "up") {
    const original = TREE["/home/alice"];
    TREE["/home/alice"] = [entry("notes.txt", "file", 2048), entry("projects", "dir"), entry("b.txt", "file", 3), entry("c.txt", "file", 4)];
    fakeServer();
    await show();
    // The test environment has no layout: give the ".." row and every row a box, one below the other.
    const rect = (el: Element) => {
      const i = rows().indexOf(el as HTMLElement);
      const top = el.matches("[data-up-row]") ? 60 : i < 0 ? -1000 : 100 + i * 32;
      return { x: 0, y: top, left: 0, top, right: 500, bottom: top + 32, width: 500, height: 32, toJSON() { return this; } } as DOMRect;
    };
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return rect(this); });
    const row = (n: string) => rows().find((r) => r.dataset.name === n)!;
    const ctrl = async (n: string) => { await act(async () => { row(n).dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })); }); };
    // A listing that is still being reloaded would clear the selection: let it settle first.
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await click(row("b.txt"));
    await ctrl("c.txt");
    const rowY = (n: string) => 100 + rows().indexOf(row(n)) * 32 + 16;
    const to = target === "up" ? { clientX: 20, clientY: 76 } : { clientX: 20, clientY: rowY("projects") };
    const ptr = (type: string, init: PointerEventInit, el: EventTarget) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, ...init }));
    await act(async () => { ptr("pointerdown", { clientX: 20, clientY: rowY("b.txt") }, row("b.txt")); });
    await act(async () => { ptr("pointermove", { clientX: 20, clientY: rowY("b.txt") + 12 }, document); });
    await act(async () => { ptr("pointermove", to, document); });
    await act(async () => { ptr("pointerup", to, document); });
    // The moves run one after another: wait until both have been asked for (a slow machine needs more than one tick).
    for (let i = 0; i < 100 && invoke.mock.calls.filter((c) => c[0] === "sftp_move").length < 2; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    // dnd-kit keeps swallowing clicks for 50 ms after a drop (the click a real mouse sends): do not leak that into the next test.
    await act(async () => { await new Promise((r) => setTimeout(r, 80)); });
    spy.mockRestore();
    TREE["/home/alice"] = original;
    return invoke.mock.calls.filter((c) => c[0] === "sftp_move").map((c) => c[1] as Record<string, unknown>);
  }

  it("dragging one of several selected items onto a folder moves all of them", async () => {
    const moves = await dragSelectedTo("projects");
    expect(moves.map((m) => [m.from, m.to])).toEqual([["/home/alice/b.txt", "/home/alice/projects/b.txt"], ["/home/alice/c.txt", "/home/alice/projects/c.txt"]]);
  });

  it("dropping the selection on the \"..\" row moves all of it up one folder", async () => {
    const moves = await dragSelectedTo("up");
    expect(moves.map((m) => [m.from, m.to])).toEqual([["/home/alice/b.txt", "/home/b.txt"], ["/home/alice/c.txt", "/home/c.txt"]]);
  });

  it("has a folder tree: open it, see the sub-folders, click one to go there", async () => {
    fakeServer();
    await show();
    expect(document.querySelector("[data-testid='remote-tree']")).toBeNull();
    await click(button("Show folders"));
    const tree = document.querySelector("[data-testid='remote-tree']")!;
    expect(tree.textContent).toContain("projects");
    await click(tree.querySelector("[data-tree-path='/home/alice/projects']")!);
    expect(invoke).toHaveBeenCalledWith("sftp_list", expect.objectContaining({ path: "/home/alice/projects" }));
    expect(names()).toEqual(["app.log"]);
    await click(button("Hide folders"));
    expect(document.querySelector("[data-testid='remote-tree']")).toBeNull();
  });

  it("has checkboxes: one per row to add or remove it, and one in the header for all", async () => {
    fakeServer();
    await show();
    const box = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label='${label}']`)!;
    const picked = () => rows().filter((r) => r.getAttribute("aria-selected") === "true").map((r) => r.dataset.name);
    await click(box("Select projects"));
    await click(box("Select notes.txt"));
    expect(picked()).toEqual(["projects", "notes.txt"]);   // a checkbox adds without clearing
    await click(box("Select projects"));
    expect(picked()).toEqual(["notes.txt"]);
    await click(box("Select all"));
    expect(picked()).toEqual(["projects", "notes.txt"]);
    await click(box("Select all"));
    expect(picked()).toEqual([]);
  });

  it("this PC's pane: Ctrl+A and the arrow keys select, like the server's list", async () => {
    fakeServer();
    await show();
    await click(button("Show this PC beside the server"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const grid = document.querySelector<HTMLElement>("[aria-label='Files on this PC']")!;
    const key = async (k: string, init: KeyboardEventInit = {}) => { await act(async () => { grid.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init })); }); };
    const picked = () => [...grid.querySelectorAll<HTMLElement>("[role=row]")].filter((r) => r.getAttribute("aria-selected") === "true").map((r) => r.dataset.localName);
    await key("a", { ctrlKey: true });
    expect(picked()).toEqual(["site", "a.txt"]);
    await key("Home");
    expect(picked()).toEqual(["site"]);
    await key("ArrowDown", { shiftKey: true });
    expect(picked()).toEqual(["site", "a.txt"]);
  });

  it("copies an item and pastes a copy: into another folder, and into the same one with a free name", async () => {
    fakeServer();
    await show();
    await click(rows()[1]);                       // notes.txt
    await click(button("Copy"));
    await click(button("Paste"));                 // same folder: the server picks "notes (2).txt"
    expect(invoke).toHaveBeenCalledWith("sftp_copy", expect.objectContaining({ from: "/home/alice/notes.txt", to: "/home/alice/notes.txt", onConflict: "keep_both" }));
    await act(async () => { rows()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    await click(button("Paste"));                 // the copy stays marked
    expect(invoke).toHaveBeenCalledWith("sftp_copy", expect.objectContaining({ from: "/home/alice/notes.txt", to: "/home/alice/projects/notes.txt", onConflict: "fail" }));
    expect(invoke).not.toHaveBeenCalledWith("sftp_move", expect.anything());
  });

  it("Ctrl+C copies the selection, and the arrow keys, Shift and Home/End move it", async () => {
    fakeServer();
    await show();
    const root = document.querySelector<HTMLElement>("[data-testid='remote-files']")!;
    const key = async (k: string, init: KeyboardEventInit = {}) => { await act(async () => { root.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init })); }); };
    const picked = () => rows().filter((r) => r.getAttribute("aria-selected") === "true").map((r) => r.dataset.name);
    await click(rows()[0]);
    await key("ArrowDown");
    expect(picked()).toEqual([names()[1]]);
    await key("ArrowUp", { shiftKey: true });
    expect(picked()).toEqual([names()[0], names()[1]]); // Shift extends from where the arrows started
    await key("End");
    expect(picked()).toEqual([names()[names().length - 1]]);
    await key("Home");
    expect(picked()).toEqual([names()[0]]);
    await key("c", { ctrlKey: true });
    await click(button("Paste"));
    expect(invoke).toHaveBeenCalledWith("sftp_copy", expect.objectContaining({ from: `/home/alice/${names()[0]}` }));
  });

  it("cuts an item and pastes it into another folder (a move)", async () => {
    fakeServer();
    await show();
    await click(rows()[1]);                       // notes.txt
    await click(button("Cut"));
    await click(button("Paste"));                 // same folder: nothing to move
    expect(invoke).not.toHaveBeenCalledWith("sftp_move", expect.anything());
    await act(async () => { rows()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    await click(button("Paste"));
    expect(invoke).toHaveBeenCalledWith("sftp_move", expect.objectContaining({ id: expect.any(Number), from: "/home/alice/notes.txt", to: "/home/alice/projects/notes.txt", onConflict: "fail" }));
  });

  it("changes permissions from the grid and applies the octal number", async () => {
    fakeServer();
    await show();
    await click(rows()[1]);
    await click(button("Permissions"));
    const octal = document.querySelector<HTMLInputElement>("#remote-octal")!;
    expect(octal.value).toBe("644");
    const box = document.querySelector<HTMLInputElement>("input[aria-label='Others write']")!;
    await click(box);
    expect(octal.value).toBe("646");
    await click([...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Apply")!);
    expect(invoke).toHaveBeenCalledWith("sftp_chmod", expect.objectContaining({ path: "/home/alice/notes.txt", mode: 0o646 }));
  });

  it("follows the file manager settings: hidden files, sort order, double-click download, no delete prompt", async () => {
    localStorage.setItem("pref:filesPrefs", JSON.stringify({ showHidden: true, sortKey: "size", sortDesc: true, openAction: "download", useTrash: false, confirmDelete: false }));
    try {
      fakeServer();
      await show();
      expect(names()).toEqual(["projects", "notes.txt", ".bashrc"]);   // dot files shown, files by size, largest first
      pickSave.mockResolvedValue("C:/out/notes.txt");
      await act(async () => { rows()[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
      expect(invoke).toHaveBeenCalledWith("sftp_download", expect.objectContaining({ remote: "/home/alice/notes.txt" }));
      expect(invoke).not.toHaveBeenCalledWith("sftp_read", expect.anything());
      await click(rows()[1]);
      await click(button("Delete"));
      expect(invoke).toHaveBeenCalledWith("sftp_remove", expect.objectContaining({ path: "/home/alice/notes.txt" }));
    } finally { localStorage.removeItem("pref:filesPrefs"); }
  });

  it("switches between the list and a grid, remembers it, and the grid opens and selects like the list", async () => {
    localStorage.removeItem("pref:filesPrefs");
    fakeServer();
    await show();
    expect(document.querySelector("[data-remote-grid]")).toBeNull();
    await click(button("Grid view"));
    expect(document.querySelector("[data-remote-grid]")).not.toBeNull();
    expect(names()).toEqual(["projects", "notes.txt"]);
    expect(JSON.parse(localStorage.getItem("pref:filesPrefs")!)).toMatchObject({ view: "grid", gridSize: "medium" });
    // The size control appears with the grid and is remembered too.
    expect(document.querySelector("[aria-label='Grid item size'] input[type='range']")?.getAttribute("aria-valuetext")).toBe("Medium");
    await click(button("Bigger icons"));
    expect(JSON.parse(localStorage.getItem("pref:filesPrefs")!).gridSize).toBe("large");
    expect((document.querySelector("[data-remote-grid] .grid") as HTMLElement).style.gridTemplateColumns).toContain("172px");
    // Ctrl + wheel over the grid steps the size down again.
    await act(async () => { document.querySelector("[data-remote-grid]")!.dispatchEvent(Object.assign(new Event("wheel", { bubbles: true, cancelable: true }), { ctrlKey: true, deltaY: 100 })); });
    expect(JSON.parse(localStorage.getItem("pref:filesPrefs")!).gridSize).toBe("medium");
    await click(rows()[1]);
    expect(rows()[1].getAttribute("aria-selected")).toBe("true");
    await act(async () => { rows()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    expect(names()).toEqual(["app.log"]);
    await click(button("List view"));
    expect(document.querySelector("[data-remote-grid]")).toBeNull();
    localStorage.removeItem("pref:filesPrefs");
  });

  it("uploads the files copied in File Explorer when pasting", async () => {
    fakeServer();
    osClipboard = ["C:/Users/me/report.pdf", "C:/Users/me/pic.png"];
    await show();
    await click(button("Paste"));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const ups = invoke.mock.calls.filter((c) => c[0] === "sftp_upload").map((c) => c[1] as Record<string, unknown>);
    expect(ups.map((u) => u.remote)).toEqual(["/home/alice/report.pdf", "/home/alice/pic.png"]);
    expect(ups.map((u) => u.local)).toEqual(osClipboard);
  });

  /** Ctrl+V in the file list: the web view's paste event, carrying what was copied. */
  const pasteWith = async (files: File[]) => {
    const ev = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: { files } });
    await act(async () => { document.querySelector('[data-testid="remote-files"]')!.dispatchEvent(ev); await new Promise((r) => setTimeout(r, 20)); });
    return ev;
  };

  it("uploads an image pasted with Ctrl+V (a screenshot) under a dated name", async () => {
    fakeServer();
    await show();
    const ev = await pasteWith([new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" })]);
    expect(ev.defaultPrevented).toBe(true);
    const stash = invoke.mock.calls.find((c) => c[0] === "clipboard_stash")![1] as { name: string; data: string };
    expect(stash.name).toMatch(/^Pasted image \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}\.png$/);
    expect(stash.data).toBe("AQID");
    const up = invoke.mock.calls.find((c) => c[0] === "sftp_upload")![1] as Record<string, unknown>;
    expect(up.local).toBe(`C:/Temp/notiq-paste/abc/${stash.name}`);
    expect(up.remote).toBe(`/home/alice/${stash.name}`);
    expect(toast.info).not.toHaveBeenCalledWith(expect.stringContaining("Nothing to paste"));
  });

  it("with files copied in File Explorer, Ctrl+V uploads those and stashes nothing; with nothing at all it says so", async () => {
    fakeServer();
    osClipboard = ["C:/Users/me/report.pdf"];
    await show();
    await pasteWith([new File(["x"], "report.pdf")]);
    expect(invoke).not.toHaveBeenCalledWith("clipboard_stash", expect.anything());
    expect(invoke).toHaveBeenCalledWith("sftp_upload", expect.objectContaining({ local: "C:/Users/me/report.pdf" }));
    osClipboard = [];
    invoke.mockClear();
    await pasteWith([]);
    expect(invoke).not.toHaveBeenCalledWith("sftp_upload", expect.anything());
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("Nothing to paste"));
  });

  it("pastes into a folder from its context menu, and prefers items cut here over files that were already on the clipboard", async () => {
    fakeServer();
    osClipboard = ["C:/Users/me/old.txt"];          // copied in File Explorer before the cut
    await show();
    await click(rows()[1]);                          // notes.txt
    await click(button("Cut"));                      // remembers what the clipboard held
    await act(async () => { rows()[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem], [role=menu] button")].find((b) => b.textContent?.startsWith("Paste into folder"))!;
    await click(item);
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(invoke).not.toHaveBeenCalledWith("sftp_upload", expect.anything());
    expect(invoke).toHaveBeenCalledWith("sftp_move", expect.objectContaining({ from: "/home/alice/notes.txt", to: "/home/alice/projects/notes.txt" }));
  });

  it("shows the Trash button as empty when nothing is in the Trash", async () => {
    fakeServer();
    const base = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => (cmd === "sftp_trash_list" ? [] : base(cmd, args)));
    await show();
    expect(button("Trash").parentElement!.textContent).toBe("");   // no count badge
  });

  const dialogButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label)!;
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

  it("asks what to do when a moved item's name is taken, and keeps both when told to", async () => {
    fakeServer();
    const base = invoke.getMockImplementation()!;
    let first = true;
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "sftp_move" && first) { first = false; throw "already_exists"; }
      return base(cmd, args);
    });
    await show();
    await click(rows()[1]);                          // notes.txt
    await click(button("Cut"));
    await act(async () => { rows()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    await click(button("Paste"));
    await settle();
    expect(document.body.textContent).toContain("already exists there");
    await click(dialogButton("Keep both"));
    await settle();
    const moves = invoke.mock.calls.filter((c) => c[0] === "sftp_move").map((c) => (c[1] as Record<string, unknown>).onConflict);
    expect(moves).toEqual(["fail", "keep_both"]);
  });

  it("downloads a folder into a chosen folder, and merges when it already exists there", async () => {
    fakeServer();
    const base = invoke.getMockImplementation()!;
    let first = true;
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "sftp_download" && first) { first = false; throw "already_exists_folder"; }
      return base(cmd, args);
    });
    pickOpen.mockResolvedValue("C:/out");
    await show();
    await click(rows()[0]);                          // the "projects" folder
    await click(button("Download"));
    await settle();
    expect(pickSave).not.toHaveBeenCalled();         // a folder asks for a folder, not a file name
    expect(document.body.textContent).toContain("Merge into the existing folder");
    await click(dialogButton("Skip matching files"));
    await settle();
    const calls = invoke.mock.calls.filter((c) => c[0] === "sftp_download").map((c) => c[1] as Record<string, unknown>);
    expect(calls.map((c) => c.local)).toEqual(["C:/out/projects", "C:/out/projects"]);
    expect(calls.map((c) => c.merge)).toEqual([null, "skip"]);
  });

  it("downloads several items as one ZIP file, and asks before replacing one already there", async () => {
    fakeServer();
    const base = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "sftp_download_zip" && !args.overwrite) throw "already_exists";
      if (cmd === "sftp_download_zip") return 10;
      return base(cmd, args);
    });
    pickSave.mockResolvedValue("C:/out/items.zip");
    await show();
    await click(rows()[0]);
    await act(async () => { rows()[1].dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })); });
    await click(button("Download"));
    await settle();
    expect(pickOpen).not.toHaveBeenCalled();
    expect(pickSave).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: "alice (2 items).zip" }));
    expect(document.body.textContent).toContain("already exists");
    await click(dialogButton("Replace"));
    await settle();
    const calls = invoke.mock.calls.filter((c) => c[0] === "sftp_download_zip").map((c) => c[1] as Record<string, unknown>);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ dir: "/home/alice", local: "C:/out/items.zip", overwrite: true });
    expect((calls[1].names as string[]).length).toBe(2);
    expect(invoke.mock.calls.some((c) => c[0] === "sftp_download")).toBe(false);
  });

  it("uploads a chosen folder", async () => {
    fakeServer();
    pickOpen.mockResolvedValue("C:/Users/me/site");
    await show();
    await click(button("Upload folder"));
    await settle();
    expect(pickOpen).toHaveBeenCalledWith(expect.objectContaining({ directory: true }));
    expect(invoke).toHaveBeenCalledWith("sftp_upload", expect.objectContaining({ local: "C:/Users/me/site", remote: "/home/alice/site", merge: null }));
  });

  it("signs in again when the connection drops, and shows the same folder", async () => {
    fakeServer();
    const base = invoke.getMockImplementation()!;
    let drop = false;
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "sftp_list" && drop) { drop = false; throw "The connection to the server was closed. Reconnect to continue."; }
      return base(cmd, args);
    });
    await show();
    await act(async () => { rows()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    expect(names()).toEqual(["app.log"]);
    const opens = () => invoke.mock.calls.filter((c) => c[0] === "sftp_open").length;
    expect(opens()).toBe(1);
    drop = true;
    await click(button("Refresh"));                  // the list call fails with a connection error
    await settle();
    expect(opens()).toBe(2);                         // signed in again
    expect(names()).toEqual(["app.log"]);            // and the folder is back
    expect(document.body.textContent).not.toContain("Connection lost");
    const ids = invoke.mock.calls.filter((c) => c[0] === "sftp_open").map((c) => (c[1] as Record<string, unknown>).id);
    expect(new Set(ids).size).toBe(2);               // under a new session id
  });

  it("F5 and Ctrl+R reload the folder listing, not the window", async () => {
    fakeServer();
    await show();
    const lists = () => invoke.mock.calls.filter((c) => c[0] === "sftp_list").length;
    const before = lists();
    let ev!: KeyboardEvent;
    await act(async () => { ev = new KeyboardEvent("keydown", { key: "F5", bubbles: true, cancelable: true }); window.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    expect(lists()).toBe(before + 1);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "r", ctrlKey: true, bubbles: true, cancelable: true })); });
    expect(lists()).toBe(before + 2);
  });

  it("Ctrl+F focuses the Filter box instead of the web view's find, and Esc clears it", async () => {
    fakeServer();
    await show();
    const press = (key: string, init: KeyboardEventInit = {}) => {
      const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      window.dispatchEvent(ev);
      return ev;
    };
    const box = document.querySelector<HTMLInputElement>("input[aria-label='Filter files']")!;
    expect(document.activeElement).not.toBe(box);
    let ev!: KeyboardEvent;
    await act(async () => { ev = press("f", { ctrlKey: true }); });
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(box);
    // Typing filters; Esc empties it and leaves the box.
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { set.call(box, "note"); box.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(names()).toEqual(["notes.txt"]);
    await act(async () => { box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(box.value).toBe("");
    expect(document.activeElement).not.toBe(box);
    expect(names()).toEqual(["projects", "notes.txt"]);
    // Ctrl+Shift+F is not ours.
    await act(async () => { ev = press("F", { ctrlKey: true, shiftKey: true }); });
    expect(ev.defaultPrevented).toBe(false);
  });
});

describe("RemoteFilesPanel: Open SSH terminal", () => {
  it("asks for the same server with the same sign-in, and sends no secret", async () => {
    fakeServer();
    const open = vi.fn();
    await act(async () => { root.render(<RemoteFilesPanel target={target} onOpenTerminal={open} />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await click(button("Open SSH terminal"));
    expect(open).toHaveBeenCalledWith({ path: "C:/v/web.nqv", auth: "password", title: "Web server" });
  });

  it("is not offered where there is no way to a terminal", async () => {
    fakeServer();
    await show();
    expect(button("Open SSH terminal")).toBeUndefined();
  });
});

describe("RemoteFilesPanel while the vault is locked", () => {
  const lock = () => act(async () => { useVaultStore.setState({ unlocked: false }); });
  const unlock = () => act(async () => { useVaultStore.setState({ unlocked: true }); });
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const content = () => document.querySelector<HTMLElement>(".lock-curtain-content")!;
  const curtainText = () => document.querySelector("[data-testid=lock-curtain]")!.textContent;
  const dialogs = () => document.querySelectorAll('[role="dialog"], [role="alertdialog"]');

  it("goes behind the curtain without signing in again, and comes back as it was", async () => {
    fakeServer();
    await show();
    const panel = document.querySelector("[data-testid=remote-files]");
    await lock();
    expect(content().hasAttribute("inert")).toBe(true);
    expect(curtainText()).toContain("Your server connection is still open.");
    await unlock();
    expect(document.querySelector("[data-testid=lock-curtain]")).toBeNull();
    expect(document.querySelector("[data-testid=remote-files]")).toBe(panel);
    expect(names()).toEqual(["projects", "notes.txt"]);
    expect(invoke.mock.calls.filter((c) => c[0] === "sftp_open")).toHaveLength(1);
    expect(invoke).not.toHaveBeenCalledWith("sftp_close", expect.anything());
  });

  it("drops an open delete question, so nothing can be deleted from above the curtain", async () => {
    localStorage.setItem("pref:filesPrefs", JSON.stringify({ useTrash: false }));
    try {
      fakeServer();
      await show();
      await click(rows()[1]);
      await click(button("Delete"));
      expect(dialogs().length).toBe(1);
      await lock();
      expect(dialogs().length).toBe(0);
      await unlock();
      expect(dialogs().length).toBe(0); // not waiting to be confirmed afterwards either
      expect(invoke).not.toHaveBeenCalledWith("sftp_remove", expect.anything());
    } finally { localStorage.removeItem("pref:filesPrefs"); }
  });

  it("forgets everything it showed when the vault is swapped, before the curtain lifts", async () => {
    fakeServer();
    await show();
    await act(async () => { rows()[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    expect(names()).toEqual(["app.log"]);
    await lock();
    invoke.mockImplementation(async (cmd: string) => { if (cmd === "sftp_open") throw "VAULT_LOCKED"; return undefined; });
    await act(async () => { heard.get("vault:sessions-ended")!({ payload: null }); });
    await settle();
    await unlock();
    expect(document.body.textContent).not.toContain("app.log");
    expect(rows()).toHaveLength(0);
  });

  it("starts nothing from a file picker that was still open when the vault locked", async () => {
    fakeServer();
    let pick: (v: string[]) => void = () => {};
    pickOpen.mockImplementation(() => new Promise((r) => { pick = r; }));
    await show();
    await click(button("Upload"));
    await lock();
    await act(async () => { pick(["C:/x/secret.txt"]); });
    await settle();
    expect(invoke).not.toHaveBeenCalledWith("sftp_upload", expect.anything());
  });

  it("keeps a running transfer's question until the vault is unlocked", async () => {
    fakeServer();
    const plain = invoke.getMockImplementation()!;
    let fail: (e: string) => void = () => {};
    let first = true;
    invoke.mockImplementation((cmd: string, args: Record<string, unknown>) => {
      if (cmd === "sftp_upload" && first) { first = false; return new Promise((_r, reject) => { fail = reject; }); }
      return plain(cmd, args);
    });
    pickOpen.mockResolvedValue(["C:/x/report.txt"]);
    await show();
    await click(button("Upload"));
    await settle();
    await lock();
    expect(curtainText()).toContain("A transfer is still running.");
    await act(async () => { fail("already_exists"); });
    await settle();
    expect(dialogs().length).toBe(0);
    expect(curtainText()).toContain("waiting for your answer");
    await unlock();
    expect(dialogs().length).toBe(1);
    expect(document.body.textContent).toContain("report.txt\u201d?");
  });
});

