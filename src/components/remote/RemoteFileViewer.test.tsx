// @vitest-environment happy-dom
/**
 * The remote file viewer: a Markdown file opens as a page (Edit / Preview), a CSV or TSV file as a table (Text / Table),
 * any other text only in the editor. The preview follows what is typed, saved or not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

const invoke = vi.fn(async (_c: string, _a?: unknown): Promise<unknown> => null);
vi.mock("@tauri-apps/api/core", () => ({ invoke: (c: string, a?: unknown) => invoke(c, a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));
// Exercise the real loader setup, but use a textarea instead of rendering Monaco.
const configure = vi.fn();
const renderEditor = vi.fn();
vi.mock("monaco-editor", () => ({ editor: {} }));
vi.mock("@monaco-editor/react", () => ({
  loader: { config: configure },
  DiffEditor: ({original,modified}:{original:string;modified:string}) => <div data-testid="comparison">{original} vs {modified}</div>,
  default: ({ value, onChange, language }: { value: string; onChange: (v: string) => void; language: string }) => {
    renderEditor();
    return <textarea data-testid="editor" data-language={language} value={value} onChange={(e) => onChange(e.target.value)} />;
  },
}));
const toast = { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn() };
vi.mock("../../lib/toast", () => ({ toast }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { RemoteFileViewer } = await import("./RemoteFileViewer");

const b64 = (s: string) => btoa(unescape(encodeURIComponent(s)));
const files: Record<string, string> = {
  "/home/me/README.md": "# Hello\n\nSome **bold** text.\n",
  "/home/me/data.csv": "name,qty\nbolt,10\nnut,9\n",
  "/home/me/data.tsv": "a\tb\n1\t2\n",
  "/home/me/notes.txt": "plain text\n",
};

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (label: string) => Array.from(document.querySelectorAll("button, [role=radio]")).find((b) => b.textContent?.trim() === label) as HTMLElement | undefined;
const click = async (el: Element | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const q = (sel: string) => document.querySelector(sel);

async function open(path: string) {
  invoke.mockImplementation(async (cmd: string, args?: unknown) => {
    if (cmd === "sftp_read") return { data: b64(files[(args as { path: string }).path]), mtime: 1, size: 10 };
    if (cmd === "sftp_write") return 2;
    return null;
  });
  await act(async () => { root.render(<RemoteFileViewer session={1} path={path} name={path.split("/").pop()!} onClose={onClose} onDownload={() => {}} onSaved={() => {}} />); });
  await flush(); await flush();
}

beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); invoke.mockReset(); onClose.mockReset(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("RemoteFileViewer", () => {
  it("configures bundled Monaco before the first remote text editor mounts", async () => {
    await open("/home/me/notes.txt");
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(configure).toHaveBeenCalledWith({ monaco: await import("monaco-editor") });
    expect(configure).toHaveBeenCalledBefore(renderEditor);
    expect((q("[data-testid=editor]") as HTMLTextAreaElement).value).toBe(files["/home/me/notes.txt"]);
  });

  it("compares a revision and sends the original along on confirmed restore", async () => {
    await open("/home/me/notes.txt");
    const base = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd, args) => cmd === "sftp_history" ? [{at:1000, text:"previous"}] : base(cmd,args));
    await click(q('[aria-label="File history"]')!);
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(q("[data-testid=comparison]")?.textContent).toContain("previous vs plain text");
    await click(button("Restore version"));
    expect(invoke).not.toHaveBeenCalledWith("sftp_write",expect.anything());
    await click(button("Restore and save"));
    expect(invoke).toHaveBeenCalledWith("sftp_write",expect.objectContaining({text:"previous", original:"plain text\n",force:false}));
  });

  it("notices when the open file changes on the server, and reloads it or keeps the edits", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let serverTime = 1;
      await open("/home/me/notes.txt");
      const base = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (cmd: string, args?: unknown) => {
        if (cmd === "sftp_props") return [{ path: "/home/me/notes.txt", kind: "file", mtime: serverTime }];
        if (cmd === "sftp_read") return { data: b64(serverTime > 1 ? "new from server" : files["/home/me/notes.txt"]), mtime: serverTime, size: 10 };
        return base(cmd, args);
      });
      await act(async () => { vi.advanceTimersByTime(5000); }); await flush();
      expect(q("[data-changed-banner]")).toBeNull();                 // unchanged: nothing to say

      serverTime = 7;
      await act(async () => { vi.advanceTimersByTime(5000); }); await flush();
      expect(q("[data-changed-banner]")!.textContent).toContain("changed on the server");
      expect(button("Keep mine")).toBeUndefined();                     // nothing typed here: just reload
      await click(button("Reload"));
      await flush();
      expect(q("[data-changed-banner]")).toBeNull();
      expect((q("[data-testid=editor]") as HTMLTextAreaElement).value).toBe("new from server");

      // With unsaved edits, the edits can be kept.
      const ed = q("[data-testid=editor]") as HTMLTextAreaElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ed, "mine");
        ed.dispatchEvent(new Event("input", { bubbles: true }));
      });
      serverTime = 9;
      await act(async () => { vi.advanceTimersByTime(5000); }); await flush();
      expect(q("[data-changed-banner]")!.textContent).toContain("while you were editing");
      await click(button("Keep mine"));
      expect(q("[data-changed-banner]")).toBeNull();
      expect((q("[data-testid=editor]") as HTMLTextAreaElement).value).toBe("mine");
    } finally { vi.useRealTimers(); }
  });

  it("a Markdown file opens as a page, with Edit and Preview", async () => {
    await open("/home/me/README.md");
    expect(q("[data-testid=markdown-view] h1")!.textContent).toBe("Hello");
    expect(q("[data-testid=editor]")).toBeNull();
    expect(q('[role=radiogroup][aria-label="Markdown view"]')).toBeTruthy();
    expect(button("Preview")!.getAttribute("aria-checked")).toBe("true");
  });

  it("Edit shows the editor with the text, and Preview goes back", async () => {
    await open("/home/me/README.md");
    await click(button("Edit"));
    expect((q("[data-testid=editor]") as HTMLTextAreaElement).value).toBe("# Hello\n\nSome **bold** text.\n");
    expect(q("[data-testid=markdown-view]")).toBeNull();
    await click(button("Preview"));
    expect(q("[data-testid=markdown-view]")).toBeTruthy();
  });

  it("the preview shows what was typed, before it is saved", async () => {
    await open("/home/me/README.md");
    await click(button("Edit"));
    await act(async () => {
      const t = q("[data-testid=editor]") as HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(t, "# Changed title\n");
      t.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("Unsaved changes");
    await click(button("Preview"));
    expect(q("[data-testid=markdown-view] h1")!.textContent).toBe("Changed title");
    expect(document.body.textContent).toContain("Unsaved changes");
  });

  it("a CSV file opens as a table, with Text and Table", async () => {
    await open("/home/me/data.csv");
    expect(q("table")).toBeTruthy();
    expect(Array.from(document.querySelectorAll("thead th")).slice(1).map((t) => t.textContent)).toEqual(["name", "qty"]);
    expect(q('[role=radiogroup][aria-label="CSV view"]')).toBeTruthy();
    expect(button("Table")!.getAttribute("aria-checked")).toBe("true");
    await click(button("Text"));
    expect((q("[data-testid=editor]") as HTMLTextAreaElement).value).toBe("name,qty\nbolt,10\nnut,9\n");
    expect(q("table")).toBeNull();
  });

  it("a TSV file opens as a table too", async () => {
    await open("/home/me/data.tsv");
    expect(Array.from(document.querySelectorAll("thead th")).slice(1).map((t) => t.textContent)).toEqual(["a", "b"]);
  });

  it("a PDF opens in the system's viewer inside the page, from a blob address, with nothing to edit", async () => {
    const created: Blob[] = [];
    const url = vi.spyOn(URL, "createObjectURL").mockImplementation((b) => { created.push(b as Blob); return "blob:http://localhost/pdf-1"; });
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    await open("/home/me/Report.PDF");
    const frame = q("iframe") as HTMLIFrameElement;
    expect(frame.getAttribute("src")).toBe("blob:http://localhost/pdf-1");
    expect(frame.getAttribute("title")).toBe("Report.PDF");
    expect(created[0].type).toBe("application/pdf");
    expect(q("[data-testid=editor]")).toBeNull();
    expect(q("[role=radiogroup]")).toBeNull();
    expect(q("[data-testid=markdown-view]")).toBeNull();
    // It may be as large as a picture.
    expect(invoke).toHaveBeenCalledWith("sftp_read", expect.objectContaining({ limit: 25 * 1024 * 1024 }));
    // Closing the viewer lets the blob go.
    await act(async () => root.unmount());
    expect(revoke).toHaveBeenCalledWith("blob:http://localhost/pdf-1");
    url.mockRestore(); revoke.mockRestore();
    root = createRoot(host);
  });

  it("a PDF over the limit says so and offers the download", async () => {
    invoke.mockImplementation(async (cmd: string) => { if (cmd === "sftp_read") throw "too_big"; return null; });
    await act(async () => { root.render(<RemoteFileViewer session={1} path="/home/me/Report.PDF" name="Report.PDF" onClose={onClose} onDownload={() => {}} onSaved={() => {}} />); });
    await flush(); await flush();
    expect(q("iframe")).toBeNull();
    expect(document.body.textContent).toMatch(/too large to open here \(the limit is 25(\.0)? MB\)/);
    expect(button("Download")).toBeTruthy();
  });

  it("any other text opens in the editor alone, with no switch", async () => {
    await open("/home/me/notes.txt");
    expect((q("[data-testid=editor]") as HTMLTextAreaElement).value).toBe("plain text\n");
    expect(q("[role=radiogroup]")).toBeNull();
    expect(q("[data-testid=markdown-view]")).toBeNull();
    expect(q("table")).toBeNull();
  });

  async function editAndSave(error: unknown) {
    await open("/home/me/notes.txt");
    const editor = q("[data-testid=editor]") as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, "my draft");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    invoke.mockRejectedValueOnce(error);
    await click(q('[aria-label="Save"]') as HTMLElement);
    return editor;
  }

  const offer = { kind: "sudo-required", ticket: "one-save", server: "alice@demo:22" };
  it("offers sudo only for the backend's explicit refusal, and Cancel preserves the draft", async () => {
    const editor = await editAndSave(offer);
    expect(document.body.textContent).toContain(offer.server);
    expect(document.body.textContent).toContain("/home/me/notes.txt");
    await click(button("Cancel"));
    expect(editor.value).toBe("my draft");
    expect(button("Save with sudo")).toBeUndefined();
    expect(invoke).not.toHaveBeenCalledWith("sftp_write_sudo", expect.anything());
  });

  it("does not elevate a partial write or an untrusted error string", async () => {
    const editor = await editAndSave("The save stopped: Permission denied");
    expect(button("Save with sudo")).toBeUndefined();
    expect(editor.value).toBe("my draft");
  });

  it.each([true, false])("sends one approved draft and only clears dirty on success (%s)", async ok => {
    const editor = await editAndSave(offer);
    (q("#file-master") as HTMLInputElement).value = "test-local";
    (q("#file-sudo") as HTMLInputElement).value = "test-remote";
    if (ok) invoke.mockResolvedValueOnce(4);
    else invoke.mockRejectedValueOnce("Sudo authentication failed.");
    await click(button("Save with sudo"));
    expect(invoke).toHaveBeenCalledWith("sftp_write_sudo", {
      id: 1, ticket: offer.ticket, path: "/home/me/notes.txt", text: "my draft", original: "plain text\n",
      master: "test-local", password: "test-remote", hello: false,
    });
    expect(editor.value).toBe("my draft");
    expect(host.textContent).toContain(ok ? "All changes saved" : "Unsaved changes");
    expect(q("#file-master")).toBeNull();
  });

  it("saving from the preview still works (Ctrl+S)", async () => {
    await open("/home/me/README.md");
    await click(button("Edit"));
    await act(async () => {
      const t = q("[data-testid=editor]") as HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(t, "# New\n");
      t.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Preview"));
    await act(async () => { (q("[role=region]") as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true })); });
    await flush();
    expect(invoke).toHaveBeenCalledWith("sftp_write", expect.objectContaining({ path: "/home/me/README.md", text: "# New\n" }));
  });

  describe("gallery navigation", () => {
    const names = ["README.md", "data.csv", "notes.txt"];
    const Host = ({ start }: { start: string }) => {
      const [name, setName] = useState(start);
      return <RemoteFileViewer session={1} path={`/home/me/${name}`} name={name} siblings={names} onNavigate={setName}
                               onClose={onClose} onDownload={() => {}} onSaved={() => {}} />;
    };
    const mount = async (start: string) => {
      invoke.mockImplementation(async (cmd: string, args?: unknown) => {
        if (cmd === "sftp_read") return { data: b64(files[(args as { path: string }).path] ?? ""), mtime: 1, size: 10 };
        return null;
      });
      await act(async () => { root.render(<Host start={start} />); });
      await flush(); await flush();
    };
    const key = async (k: string, opts: KeyboardEventInit = {}, target?: Element) => {
      await act(async () => { (target ?? (q("[role=region]") as HTMLElement)).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...opts })); });
      await flush(); await flush();
    };
    const title = () => q("[role=region]")!.getAttribute("aria-label");

    it("shows the position and steps with the buttons and the arrow keys", async () => {
      await mount("README.md");
      expect(document.body.textContent).toContain("1 / 3");
      await click(document.querySelector("[aria-label='Next file']")!);
      expect(title()).toBe("Viewing data.csv");
      expect(document.body.textContent).toContain("2 / 3");
      await key("ArrowRight");
      expect(title()).toBe("Viewing notes.txt");
      await key("Home");
      expect(title()).toBe("Viewing README.md");
      await key("End");
      expect(title()).toBe("Viewing notes.txt");
      await key("ArrowLeft");
      expect(title()).toBe("Viewing data.csv");
    });

    it("plain arrows do not step while the editor is focused; Alt+arrow does", async () => {
      await mount("notes.txt");
      const ed = q("[data-testid=editor]")!;
      await key("ArrowLeft", {}, ed);
      expect(title()).toBe("Viewing notes.txt");
      await key("ArrowLeft", { altKey: true }, ed);
      expect(title()).toBe("Viewing data.csv");
    });

    it("asks before leaving unsaved edits, and stays if kept", async () => {
      await mount("notes.txt");
      await act(async () => {
        const t = q("[data-testid=editor]") as HTMLTextAreaElement;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(t, "changed");
        t.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await key("ArrowRight");
      expect(title()).toBe("Viewing notes.txt");
      await click(document.querySelector("[aria-label='Next file']")!);
      expect(document.body.textContent).toContain("Discard unsaved changes?");
      expect(title()).toBe("Viewing notes.txt");
      await click(button("Keep editing"));
      expect(title()).toBe("Viewing notes.txt");
      await click(document.querySelector("[aria-label='Next file']")!);
      await click(button("Discard changes"));
      expect(title()).toBe("Viewing README.md");
      expect(onClose).not.toHaveBeenCalled();
    });

    it("has no navigation for a lone file", async () => {
      await open("/home/me/notes.txt");
      expect(document.querySelector("[aria-label='Next file']")).toBeNull();
    });
  });
});
