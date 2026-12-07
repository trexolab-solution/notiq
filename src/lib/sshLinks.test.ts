import { describe, expect, it, vi } from "vitest";
import {
  isShellLang, matchSshEntry, onTerminalInput, requestTerminalInput, runnableText, slugName, sshLinkName, takePendingTerminalInput,
} from "./sshLinks";

describe("ssh links", () => {
  it("reads the server name of an ssh: link", () => {
    expect(sshLinkName("ssh://Trexolab%20VPS")).toBe("Trexolab VPS");
    expect(sshLinkName("ssh:prod/")).toBe("prod");
    expect(sshLinkName("SSH://a@b.com")).toBe("a@b.com");
    for (const bad of ["https://x", "note://x", "ssh://", "sshx://a"]) expect(sshLinkName(bad)).toBeNull();
  });

  it("finds the saved server by name, path or slug, never a trashed one or another kind", () => {
    const items = [
      { rel: "Servers/Trexolab VPS.nqv", ext: "ssh" },
      { rel: "Oracle vps1.nqv", ext: "ssh" },
      { rel: "Old.nqv", ext: "ssh", trashed_at: 5 },
      { rel: "Notes/prod.nqv", ext: "md" },
    ];
    expect(slugName("Trexolab VPS")).toBe("trexolab-vps");
    expect(matchSshEntry("trexolab vps", items)).toBe("Servers/Trexolab VPS.nqv");
    expect(matchSshEntry("trexolab-vps", items)).toBe("Servers/Trexolab VPS.nqv");
    expect(matchSshEntry("Servers/Trexolab VPS", items)).toBe("Servers/Trexolab VPS.nqv");
    expect(matchSshEntry("ORACLE VPS1", items)).toBe("Oracle vps1.nqv");
    expect(matchSshEntry("old", items)).toBeNull();
    expect(matchSshEntry("prod", items)).toBeNull();
  });

  it("runs shell blocks, and only the prompted lines of a console block", () => {
    expect(isShellLang("bash")).toBe(true);
    expect(isShellLang("Console")).toBe(true);
    expect(isShellLang("js")).toBe(false);
    expect(isShellLang(undefined)).toBe(false);
    expect(runnableText("ls -la\r\npwd\n\n", "bash")).toBe("ls -la\npwd");
    expect(runnableText("$ ls\nfile.txt\n$ pwd\n/home", "console")).toBe("ls\npwd");
    expect(runnableText("uptime", "console")).toBe("uptime");
  });

  it("keeps a terminal request until the panel takes it", () => {
    requestTerminalInput({ command: "ls", run: true });
    expect(takePendingTerminalInput()).toEqual({ command: "ls", run: true });
    expect(takePendingTerminalInput()).toBeNull();
    const l = vi.fn();
    const off = onTerminalInput(l);
    requestTerminalInput({ command: "pwd", run: false });
    expect(l).toHaveBeenCalledWith({ command: "pwd", run: false });
    off();
  });
});
