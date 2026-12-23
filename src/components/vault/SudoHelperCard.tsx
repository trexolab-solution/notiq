import { useCallback, useEffect, useState } from "react";
import { Section } from "./EntryParts";
import { CopyIconButton } from "./CopyIconButton";
import { Toggle } from "../ui/Toggle";
import { SudoInstall } from "./SudoInstall";
import { SudoDevices } from "./SudoDevices";
import { onSudoChanged, sudoHistory, sudoSetup, sudoStopAuto, sudoUpdate, sudoWatch, type SudoRecord, type SudoSetup } from "../../lib/sudo";

/** One entry's switch for approving root commands, and what its server has to be set up with. */
export function SudoHelperCard({ path, onSavePassword }: { path: string; onSavePassword: (password: string) => void }) {
  const [setup, setSetup] = useState<SudoSetup | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<SudoRecord[]>([]);
  const [error, setError] = useState("");

  const read = useCallback(() => {
    // Fails while the vault is locked, or outside the desktop app: the card then stays away.
    void Promise.resolve().then(() => sudoSetup(path)).then(setSetup).catch(() => setSetup(null));
    void Promise.resolve().then(() => sudoHistory(path)).then((got) => setHistory(got ?? [])).catch(() => setHistory([]));
  }, [path]);
  useEffect(() => { read(); return onSudoChanged(read); }, [read]);
  // "Running without asking" runs out on its own.
  const running = !!setup?.auto.length;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(read, 15_000);
    return () => clearInterval(t);
  }, [running, read]);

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

  const update = async () => {
    setBusy(true);
    setError("");
    try {
      await sudoUpdate(path);
      // The helper restarts a moment after it answers; following anew reads its new version.
      await new Promise((r) => setTimeout(r, 8000));
      setSetup(await sudoWatch(path, true));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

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
      {/* Offered whenever watching: the version heard from the server comes through the login's shell. */}
      {setup.watching && (setup.outdated || setup.download) && (
        <p className={`m-0 mt-2 text-xs ${setup.outdated ? "text-[var(--color-warning)]" : "text-[var(--color-text-muted)]"}`}>
          {setup.outdated && "The server's helper is older than this Notiq. "}
          {setup.download ? (
            <button type="button" disabled={busy} onClick={() => void update()}
                    className="cursor-pointer border-0 bg-transparent p-0 text-[var(--color-accent)] underline disabled:opacity-50">
              {busy ? "Updating…" : "Update it (you approve the command)"}
            </button>
          ) : "Run install.sh from the new version on it."}
        </p>
      )}
      {setup.auto.length > 0 && (
        <div className="mt-2 rounded-md border border-[var(--color-border)] px-2 py-1.5 text-xs">
          <p className="m-0 font-medium">Running without asking</p>
          <ul className="m-0 mt-1 list-none p-0">
            {setup.auto.map((a) => (
              <li key={a.command} className="break-all">
                <code className="font-mono">{a.command}</code>
                <span className="text-[var(--color-text-muted)]"> · {a.runsLeft} left, {Math.ceil(a.secondsLeft / 60)} min</span>
              </li>
            ))}
          </ul>
          <button type="button" className="mt-1 cursor-pointer border-0 bg-transparent p-0 text-[var(--color-accent)] underline"
                  onClick={() => void sudoStopAuto(path).then(setSetup).catch((e) => setError(String(e)))}>
            Ask again
          </button>
        </div>
      )}
      <SudoDevices path={path} code={setup.code} />
      {history.length > 0 && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-[var(--color-text-muted)]">History</summary>
          <ul className="m-0 mt-1 max-h-48 list-none overflow-auto p-0">
            {history.map((r, i) => (
              <li key={`${r.at}-${i}`} className="border-t border-[var(--color-border)] py-1 first:border-t-0">
                <code className="break-all font-mono">{r.command}</code>
                {r.script && (
                  <details>
                    <summary className="cursor-pointer text-[var(--color-text-muted)]">Script</summary>
                    <pre className="m-0 mt-1 overflow-auto whitespace-pre-wrap break-all font-mono [direction:ltr] [unicode-bidi:bidi-override]">{r.script}</pre>
                  </details>
                )}
                <div className="text-[var(--color-text-muted)]">
                  <span className={r.decision === "denied" ? "text-[var(--color-danger,#dc2626)]" : ""}>{r.decision}</span>
                  {" · "}{r.user} in {r.folder} · {new Date(r.at * 1000).toLocaleString()}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-[var(--color-text-muted)]">Set up the server</summary>
        {setup.download ? (
          <>
            <SudoInstall path={path} login={setup.login} passwordSaved={setup.passwordSaved} onSavePassword={onSavePassword} onInstalled={() => void change(true)} />
            <p className="m-0 mt-1 text-[var(--color-text-muted)]">
              Log in to the server as root itself (the provider's web console), not <span className="font-mono">su</span> from the
              account your AI agent uses, and run this one command. It downloads the helper, checks it and installs it.
            </p>
            <div className="mt-1 flex items-start gap-2">
              <code className="max-h-32 min-w-0 flex-1 overflow-auto break-all rounded-md bg-[var(--color-bg-tertiary)] px-2 py-1 font-mono">{setup.download}</code>
              <CopyIconButton value={setup.download} label="install command" />
            </div>
          </>
        ) : (
          <>
          <p className="m-0 mt-1 text-[var(--color-text-muted)]">
            The one-click <strong>Install on server</strong> button comes with a released version of Notiq. This build has no
            released helper, so set it up by hand:
          </p>
          <ol className="m-0 mt-1 flex list-decimal flex-col gap-1 pl-4">
            <li>Copy the helper's folder (<span className="font-mono">sudo-helper/dist</span>) to the server.</li>
            <li>
              Log in as root itself (the provider's web console), not <span className="font-mono">su</span> from the account your AI agent uses.
              Copy the folder where only root can write: <code className="break-all font-mono">cp -r FOLDER /root/notiq-helper && cd /root/notiq-helper</code>
            </li>
            <li>
              Check the copies with <code className="font-mono">sha256sum *</code> against the files on this computer, not against
              a list that came with them.
            </li>
            <li>Then run:</li>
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
          </>
        )}
        <p className="m-0 mt-1 text-[var(--color-text-muted)]">Experimental: try it on a test server first.</p>
      </details>
    </Section>
  );
}
