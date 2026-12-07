import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const { fileChanged, joinLocal, planSync } = await import("./localFiles");
type L = import("./localFiles").LocalListing;
type R = import("./sftp").RemoteEntry;

const f = (name: string, size: number, mtime: number, hidden = false) => ({ name, kind: "file" as const, size, mtime, hidden });
const d = (name: string) => ({ name, kind: "dir" as const, size: 0, mtime: 1, hidden: false });
const rf = (name: string, size: number, mtime: number): R => ({ name, kind: "file", link: false, size, mtime, mode: 0o644 });
const rd = (name: string): R => ({ name, kind: "dir", link: false, size: 0, mtime: 1, mode: 0o755 });

describe("local files", () => {
  it("joins paths with the separator the folder uses", () => {
    expect(joinLocal("C:\\Users\\me", "a.txt")).toBe("C:\\Users\\me\\a.txt");
    expect(joinLocal("C:\\", "a.txt")).toBe("C:\\a.txt");
    expect(joinLocal("/home/me", "a.txt")).toBe("/home/me/a.txt");
    expect(joinLocal("/", "a.txt")).toBe("/a.txt");
  });

  it("calls a file changed when its size differs or it is newer here (with a little slack)", () => {
    expect(fileChanged({ size: 5, mtime: 100 }, { size: 6, mtime: 200 })).toBe(true);
    expect(fileChanged({ size: 5, mtime: 110 }, { size: 5, mtime: 100 })).toBe(true);
    expect(fileChanged({ size: 5, mtime: 101 }, { size: 5, mtime: 100 })).toBe(false);
    expect(fileChanged({ size: 5, mtime: 50 }, { size: 5, mtime: 100 })).toBe(false); // the server's is newer
  });

  it("plans new folders whole, new and changed files one by one, and skips the rest and hidden items", async () => {
    const local: Record<string, L> = {
      "C:\\site": { path: "C:\\site", parent: "C:\\", entries: [f("index.html", 10, 500), f("same.css", 3, 100), f(".env", 1, 1, true), d("img"), d("new")] },
      "C:\\site\\img": { path: "C:\\site\\img", parent: "C:\\site", entries: [f("logo.png", 20, 1)] },
    };
    const remote: Record<string, R[]> = {
      "/var/www": [rf("index.html", 9, 400), rf("same.css", 3, 100), rd("img")],
      "/var/www/img": [],
    };
    const plan = await planSync("C:\\site", "/var/www", { listLocal: async (p) => local[p], listRemote: async (p) => remote[p] });
    expect(plan.items.map((i) => [i.kind, i.rel, i.remote])).toEqual([
      ["new-file", "img/logo.png", "/var/www/img/logo.png"],
      ["changed-file", "index.html", "/var/www/index.html"],
      ["new-dir", "new", "/var/www/new"],
    ]);
    expect(plan.bytes).toBe(30);
    expect(plan.same).toBe(1);
    expect(plan.truncated).toBe(false);
    const withHidden = await planSync("C:\\site", "/var/www", { includeHidden: true, listLocal: async (p) => local[p], listRemote: async (p) => remote[p] });
    expect(withHidden.items.some((i) => i.rel === ".env")).toBe(true);
  });
});
