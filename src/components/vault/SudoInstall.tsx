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
  const [typing, setTyping] = useState(false);
  useEffect(() => { void Promise.resolve().then(helloStatus).then((s) => setHelloOn(s.enabled)).catch(() => {}); }, []);
  const hello = helloOn && !typing;
  const root = login === "root";
  const ready = (root || passwordSaved || !!password) && (!!master || hello) && !busy;

  const install = async () => {
    setBusy(true);
    setFailed("");
    setResult("");
    try {
      setResult(await sudoInstall(path, password, master, hello));
      // The field is only there where the entry has none, so nothing saved is replaced.
      if (keep && password) onSavePassword(password);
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

  const asks = !root && !passwordSaved;
  return (
    <div className="mt-2 flex flex-col gap-2">
      <p className="m-0 text-[var(--color-text-muted)]">
        Installs on <span className="font-mono">{login}</span>{passwordSaved && !root ? " with the password saved in this entry" : ""}.
        Has an AI agent already run as {login}? Then install by hand: it could be waiting for the password.
      </p>
      {asks && (
        <>
          <label className="flex flex-col gap-1">
            sudo password for {login}
            <PasswordInput autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
            Save this password in the entry
          </label>
        </>
      )}
      {!hello && (
        <label className="flex flex-col gap-1">
          Notiq master password
          <PasswordInput autoComplete="current-password" value={master} onChange={(e) => setMaster(e.target.value)} />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={!ready} onClick={() => void install()}
                className="cursor-pointer rounded-md border-0 bg-[var(--color-accent)] px-3 py-1.5 font-medium text-white disabled:cursor-default disabled:opacity-50">
          {busy ? "Installing…" : hello ? "Install with Windows Hello" : "Install on server"}
        </button>
        {helloOn && (
          <button type="button" onClick={() => { setTyping(!typing); setMaster(""); }}
                  className="cursor-pointer border-0 bg-transparent p-0 text-[var(--color-accent)] underline">
            {typing ? "Use Windows Hello" : "Use master password"}
          </button>
        )}
      </div>
      {failed && <pre role="alert" className="m-0 max-h-40 overflow-auto whitespace-pre-wrap text-[var(--color-danger,#dc2626)]">{failed}</pre>}
      {result && <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap text-[var(--color-text-muted)]">{result}</pre>}
    </div>
  );
}
