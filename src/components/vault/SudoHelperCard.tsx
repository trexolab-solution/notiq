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
      <dl className="m-0 mt-2 grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 text-xs">
        {([["Server id", setup.serverId, "server id"], ["Approval key", setup.approver, "approval key"]] as const).map(([term, value, label]) => (
          <div key={term} className="contents">
            <dt className="text-[var(--color-text-muted)]">{term}</dt>
            <dd className="m-0 min-w-0 break-all font-mono">{value}</dd>
            <CopyIconButton value={value} label={label} />
          </div>
        ))}
      </dl>
    </Section>
  );
}
