import { useEffect, useState } from "react";
import { PasswordInput } from "../ui/PasswordInput";
import { sudoInstall } from "../../lib/sudo";
import { helloStatus } from "../../lib/hello";

/** Installs the helper from here, over the entry's own login. Only where this build knows the helper's checksum. */
export function SudoInstall({ path, login, passwordSaved, onInstalled }: {
  path: string; login: string; passwordSaved: boolean; onInstalled: () => void;
}) {
  const [agent, setAgent] = useState("");
  const [password, setPassword] = useState("");
  const [clean, setClean] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [failed, setFailed] = useState("");
  const [master, setMaster] = useState("");
  const [helloOn, setHelloOn] = useState(false);
  useEffect(() => { void Promise.resolve().then(helloStatus).then((s) => setHelloOn(s.enabled)).catch(() => {}); }, []);
  const hello = helloOn && !master;
  const root = login === "root";
  const same = agent.trim() === login;
  const ready = !!agent.trim() && !same && clean && (root || passwordSaved || !!password) && (!!master || hello) && !busy;

  const install = async () => {
    setBusy(true);
    setFailed("");
    setResult("");
    try {
      setResult(await sudoInstall(path, agent.trim(), password, master, hello));
      setPassword("");
      setMaster("");
      onInstalled();
    } catch (e) {
      setFailed(String(e));
      // A failure may have turned Hello off.
      if (hello) setHelloOn(await helloStatus().then((s) => s.enabled).catch(() => false));
    } finally {
      setBusy(false);
    }
  };

  const field = "w-full rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1 text-xs text-[var(--color-text)]";
  return (
    <div className="mt-2 flex flex-col gap-2 rounded-md border border-[var(--color-border)] p-2">
      <p className="m-0 font-medium">Install from here</p>
      <label className="flex flex-col gap-1">
        User your AI agent runs as on the server
        <input className={field} value={agent} spellCheck={false} autoComplete="off" onChange={(e) => setAgent(e.target.value)} />
      </label>
      {same && (
        <p role="alert" className="m-0 text-[var(--color-warning)]">
          That is the account Notiq logs in with: the agent could take the password there. Give the agent its own user without
          sudo, or install from your provider's web console with the command below.
        </p>
      )}
      {!root && (
        <label className="flex flex-col gap-1">
          sudo password for {login}
          <PasswordInput autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)}
                         placeholder={passwordSaved ? "Leave empty to use the one saved in this entry" : "Not saved: type it"} />
        </label>
      )}
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={clean} onChange={(e) => setClean(e.target.checked)} />
        No AI agent has ever run as {login} on this server, through Notiq or otherwise.
      </label>
      <label className="flex flex-col gap-1">
        Notiq master password
        <PasswordInput autoComplete="current-password" value={master} onChange={(e) => setMaster(e.target.value)}
                       placeholder={helloOn ? "Or leave empty to use Windows Hello" : "Required to install"} />
      </label>
      <button type="button" disabled={!ready} onClick={() => void install()}
              className="self-start cursor-pointer rounded-md border border-[var(--color-border)] bg-[var(--color-bg-tertiary)] px-3 py-1 font-medium text-[var(--color-text)] disabled:cursor-default disabled:opacity-50">
        {busy ? "Installing…" : hello ? "Install with Windows Hello" : "Install on server"}
      </button>
      {failed && <pre role="alert" className="m-0 max-h-40 overflow-auto whitespace-pre-wrap text-[var(--color-danger,#dc2626)]">{failed}</pre>}
      {result && <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap text-[var(--color-text-muted)]">{result}</pre>}
    </div>
  );
}
