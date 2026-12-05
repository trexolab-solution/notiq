import { useEffect, useRef, useState } from "react";
import { SettingRow } from "../SettingRow";
import { SettingsGroup } from "../SettingsGroup";
import { Toggle } from "../Toggle";
import { toast } from "../../../lib/toast";
import { onSshTerminalChanged, sshTerminalOverview, sshTerminalSetEnabled, type SshTerminalOverview } from "../../../lib/sshTerminal";

export const SSH_TERMINAL_DESCRIPTION = "PowerShell, scp, git and VS Code sign in through Notiq. Switching this off turns it off for every entry.";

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

  const change = async (next: boolean) => {
    setBusy(true);
    try {
      const got = await sshTerminalSetEnabled(next);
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
                onChange={(v) => void change(v)} />
      </SettingRow>
    </SettingsGroup>
  );
}
