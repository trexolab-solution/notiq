// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { recentCommands } from "./terminalHistory";
import {
  recordPanes,
  snapshot,
  resume,
  takeLayout,
  filePlace,
  serverKey,
  resumeFile,
  resumed,
} from "./workspaceRestore";
vi.mock("./toast", () => ({ toast: { error: vi.fn() } }));
it("recognizes common prompts, deduplicates and excludes credentials and control sequences", () => {
  expect(
    recentCommands([
      "$ ls",
      "PS C:\\work> git status",
      "$ export API_KEY=test",
      "Password: 123",
      "me@host:~$ ls",
      "$ unsafe\rtext",
    ]),
  ).toEqual(["ls", "git status"]);
});
it("restores locations and split ratios only on explicit resume", () => {
  const t = { path: "server.nqv", title: "Server", auth: "key" as const };
  filePlace(serverKey(t), { dir: "/etc", name: "example.txt" });
  recordPanes([{ active: 1, panes: [{ size: 0.3 }, { size: 0.7, ssh: t }] }], 0);
  const s = snapshot([t], "vertical", 300, 400, true);
  expect(takeLayout()).toBeUndefined();
  expect(resumeFile(t)).toBeUndefined();
  const open = vi.fn();
  resume(s, open);
  expect(open).toHaveBeenCalledWith(t);
  expect(takeLayout()?.groups[0].panes[1].size).toBe(0.7);
  expect(takeLayout()).toBeUndefined();
  expect(resumeFile(t)).toEqual({ dir: "/etc", name: "example.txt" });
  resumed(t);
  expect(resumeFile(t)).toBeUndefined();
});
