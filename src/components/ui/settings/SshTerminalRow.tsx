import { useEffect, useRef, useState } from "react";
import { SettingRow } from "../SettingRow";
import { SettingsGroup } from "../SettingsGroup";
import { Toggle } from "../Toggle";
import { toast } from "../../../lib/toast";
import { Button } from "../Button";
import { CopyIconButton } from "../../vault/CopyIconButton";
import { onSshTerminalChanged, sshTerminalOverview, sshTerminalSetAgents, sshTerminalSetEnabled, sshTerminalStopAuto, type SshTerminalOverview } from "../../../lib/sshTerminal";

export const SSH_TERMINAL_DESCRIPTION = "PowerShell, scp, git and VS Code sign in through Notiq. Every SSH entry uses it unless you turn it off on that entry. Switching this off turns it off for all.";

export const SSH_AGENTS_DESCRIPTION = "Claude Code, Codex and other MCP clients can ask to run a command on a server with terminal access. You see each command and allow or deny it, unless you auto-approve a server.";

/** The line that adds Notiq to Claude Code; other clients take the same program and argument. */
export const mcpCommand = (exe: string) => `claude mcp add -s user notiq -- "${exe}" mcp`;

const countText = (n: number) => (n === 0 ? "No entry uses it yet." : n === 1 ? "1 entry uses it." : `${n} entries use it.`);

/** The whole feature's switch, with its own group: hidden entirely where the feature isn't available. */
export function SshTerminalRow() {
  const [overview, setOverview] = useState<SshTerminalOverview | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    let alive = true;
    const read = () => {
      const mine = ++seq.current;
      void Promise.resolve()
        .then(sshTerminalOverview)
        .then((got) => { if (alive && mine === seq.current) setOverview(got); })
        .catch(() => { /* not the desktop app */ });
    };
    const off = onSshTerminalChanged(read);
    read();
    return () => { alive = false; off(); };
  }, []);

  if (!overview?.available) return null;

  const change = async (set: (on: boolean) => Promise<SshTerminalOverview>, next: boolean) => {
    setBusy(true);
    try {
      const got = await set(next);
      seq.current += 1;
      setOverview(got);
    } catch (e) {
      toast.error(`Couldn't change the terminal setting: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsGroup title="Your own terminal" description="Use saved SSH entries outside Notiq.">
      <SettingRow id="vault.terminal.own-terminal" label="Use SSH entries from your own terminal"
                  description={`${SSH_TERMINAL_DESCRIPTION} ${countText(overview.count)}`}
                  keywords={["ssh", "powershell", "scp", "git", "vs code", "remote-ssh"]}>
        <Toggle aria-label="Use SSH entries from your own terminal" value={overview.enabled} disabled={busy}
                onChange={(v) => void change(sshTerminalSetEnabled, v)} />
      </SettingRow>
      <SettingRow id="vault.terminal.agents" label="Let AI agents ask to run commands"
                  description={overview.enabled ? SSH_AGENTS_DESCRIPTION : `${SSH_AGENTS_DESCRIPTION} Needs the setting above.`}
                  keywords={["ai", "agent", "mcp", "claude", "codex", "command"]}>
        <Toggle aria-label="Let AI agents ask to run commands" value={!!overview.agents} disabled={busy || !overview.enabled}
                onChange={(v) => void change(sshTerminalSetAgents, v)} />
      </SettingRow>
      {!!overview.auto?.length && (
        <div role="status" className="flex items-center gap-2 px-4 pb-3 text-xs">
          <span className="flex-1 min-w-0">Running commands without asking on: <strong>{overview.auto.join(", ")}</strong></span>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void change(sshTerminalStopAuto, false)}>Ask again</Button>
        </div>
      )}
      {overview.agents && overview.exe && (
        <div className="flex items-center gap-2 px-4 pb-3">
          <code className="flex-1 min-w-0 break-all rounded-md bg-[var(--color-bg-tertiary)] px-2 py-1 font-mono text-xs">{mcpCommand(overview.exe)}</code>
          <CopyIconButton value={mcpCommand(overview.exe)} label="command" />
        </div>
      )}
    </SettingsGroup>
  );
}
