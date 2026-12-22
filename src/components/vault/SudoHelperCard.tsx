import { useCallback, useEffect, useState } from "react";
import { Section } from "./EntryParts";
import { CopyIconButton } from "./CopyIconButton";
import { Toggle } from "../ui/Toggle";
import { onSudoChanged, sudoSetup, sudoWatch, type SudoSetup } from "../../lib/sudo";

/** One entry's switch for approving root commands, and what its server has to be set up with. */
export function SudoHelperCard({ path }: { path: string }) {
  const [setup, setSetup] = useState<SudoSetup | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const read = useCallback(() => {
    // Fails while the vault is locked, or outside the desktop app: the card then stays away.
    void Promise.resolve().then(() => sudoSetup(path)).then(setSetup).catch(() => setSetup(null));
  }, [path]);
  useEffect(() => { read(); return onSudoChanged(read); }, [read]);

  if (!setup) return null;

  const change = async (on: boolean) => {
    setBusy(true);
    setError("");
    try {
      setSetup(await sudoWatch(path, on));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const problem = error || setup.problem;

  return (
    <Section title="Approve root commands" aside={
      <Toggle aria-label="Watch this server for root commands" value={setup.watching} disabled={busy} onChange={(v) => void change(v)} />
    }>
      <p className="m-0 text-xs text-[var(--color-text-muted)]">
        {setup.watching
          ? "Watching. A command asked with notiq-run on the server shows up here for your approval."
          : "Off. Needs the Notiq helper installed on the server. Turn it on to be asked about its root commands, until the vault locks."}
      </p>
      {problem && <p role="alert" className="m-0 mt-2 text-xs text-[var(--color-danger,#dc2626)]">{problem}</p>}
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-[var(--color-text-muted)]">Set up the server</summary>
        <ol className="m-0 mt-1 flex list-decimal flex-col gap-1 pl-4">
          <li>Copy the helper's folder (<span className="font-mono">sudo-helper/dist</span>) to the server.</li>
          <li>There, from the provider's web console or a root login (not the account your AI agent uses), run:</li>
        </ol>
        {setup.install ? (
          <div className="mt-1 flex items-start gap-2">
            <code className="min-w-0 flex-1 break-all rounded-md bg-[var(--color-bg-tertiary)] px-2 py-1 font-mono">{setup.install}</code>
            <CopyIconButton value={setup.install} label="install command" />
          </div>
        ) : (
          <p className="m-0 mt-1 text-[var(--color-text-muted)]">
            Run install.sh with server id <span className="break-all font-mono">{setup.serverId}</span> and approval key <span className="break-all font-mono">{setup.approver}</span>.
          </p>
        )}
        <p className="m-0 mt-1 text-[var(--color-text-muted)]">Not security reviewed yet: try it on a test server first.</p>
      </details>
    </Section>
  );
}
