import { useEffect, useState } from "react";
import { PasswordInput } from "../ui/PasswordInput";
import { sudoInstall } from "../../lib/sudo";
import { helloStatus } from "../../lib/hello";

/** Installs the helper from here, on the entry's own login. Only where this build knows the helper's checksum. */
export function SudoInstall({ path, login, passwordSaved, onSavePassword, onInstalled }: {
  path: string; login: string; passwordSaved: boolean; onSavePassword: (password: string) => void; onInstalled: () => void;
}) {
  const [password, setPassword] = useState("");
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [failed, setFailed] = useState("");
  const [master, setMaster] = useState("");
  const [helloOn, setHelloOn] = useState(false);
  useEffect(() => { void Promise.resolve().then(helloStatus).then((s) => setHelloOn(s.enabled)).catch(() => {}); }, []);
  const hello = helloOn && !master;
  const root = login === "root";
  const ready = (root || passwordSaved || !!password) && (!!master || hello) && !busy;

  const install = async () => {
    setBusy(true);
    setFailed("");
    setResult("");
    try {
      setResult(await sudoInstall(path, password, master, hello));
      // Only into an entry that has none: a saved one (perhaps the login's) is never replaced by what was typed here.
      if (keep && password && !root && !passwordSaved) onSavePassword(password);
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

  return (
    <div className="mt-2 flex flex-col gap-2 rounded-md border border-[var(--color-border)] p-2">
      <p className="m-0 font-medium">Install from here</p>
      <p className="m-0 text-[var(--color-text-muted)]">
        Sets up <span className="font-mono">{login}</span>: its root commands then wait for your approval here. If an AI agent
        already ran as {login}, it could have set a trap for the password: use the command below instead.
      </p>
      {!root && (
        <label className="flex flex-col gap-1">
          sudo password for {login}
          <PasswordInput autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)}
                         placeholder={passwordSaved ? "Leave empty to use the one saved in this entry" : "Not saved: type it"} />
        </label>
      )}
      {!root && !passwordSaved && (
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          Save this password in the entry
        </label>
      )}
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
