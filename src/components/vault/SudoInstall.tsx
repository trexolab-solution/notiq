import { useEffect, useState } from "react";
import { CircleCheck, CircleX } from "lucide-react";
import { PasswordInput } from "../ui/PasswordInput";
import { DialogBody, DialogButton, DialogFooter } from "../ui/Dialog";
import { SudoDisclosure } from "./SudoDisclosure";
import { AGENT_NOTE, sudoInstall, sudoRemove } from "../../lib/sudo";
import { helloStatus } from "../../lib/hello";

/** Puts the helper on the server from here, over the entry's own login, or takes it off again. Only where this build
 *  knows the helper's checksum. */
export function SudoInstall({ path, login, passwordSaved, remove = false, onSavePassword, onInstalled, onBusy, onCancel, children }: {
  path: string; login: string; passwordSaved: boolean; remove?: boolean; onSavePassword: (password: string) => void; onInstalled: () => void; onBusy?: (busy: boolean) => void;
  onCancel?: () => void; children?: React.ReactNode;
}) {
  const [password, setPassword] = useState("");
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [failed, setFailed] = useState("");
  const [master, setMaster] = useState("");
  const [helloOn, setHelloOn] = useState(false);
  const [typing, setTyping] = useState(false);
  const [tell, setTell] = useState(true);
  const [forget, setForget] = useState(false);
  useEffect(() => { void Promise.resolve().then(helloStatus).then((s) => setHelloOn(s.enabled)).catch(() => {}); }, []);
  const hello = helloOn && !typing;
  const root = login === "root";
  const ready = (root || passwordSaved || !!password) && (!!master || hello) && !busy;

  const install = async () => {
    setBusy(true);
    onBusy?.(true);
    setFailed("");
    setResult("");
    try {
      setResult(await (remove ? sudoRemove(path, password, master, hello, forget) : sudoInstall(path, password, master, hello, tell)));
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
      onBusy?.(false);
    }
  };

  const asks = !root && !passwordSaved;

  // Done: the form has nothing left to do, so only what happened is shown.
  if (result) {
    // The installer says one thing per user it was given, and here they are the same one.
    const warnings = [...new Set(result.split("\n").filter((line) => line.startsWith("Warning:")))];
    return (
      <>
      <DialogBody>
        <div className="flex flex-col gap-3 text-xs">
          <div role="status" className="flex items-center gap-2 rounded-md border border-[var(--color-success,#22c55e)] bg-[color-mix(in_srgb,var(--color-success,#22c55e)_12%,transparent)] px-3 py-2.5 text-[13px] font-semibold text-[var(--color-text)]">
            <CircleCheck size={16} aria-hidden className="shrink-0 text-[var(--color-success,#22c55e)]" />
            {remove ? `Helper removed from ${login}'s server.` : `Helper installed for ${login}.`}
          </div>
          {warnings.map((line) => (
            <p key={line} className="m-0 rounded-md border border-[var(--color-warning)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-3 py-2 text-[var(--color-text)]">
              {line.replace("Warning:", "").trim()}
            </p>
          ))}
          <ServerSaid text={result} />
        </div>
      </DialogBody>
      <DialogFooter divided>
        <DialogButton variant="primary" onClick={onCancel}>Done</DialogButton>
      </DialogFooter>
      </>
    );
  }
  // The first line says what went wrong; the rest is what the server printed.
  const [why, ...rest] = failed.split("\n");

  return (
    <>
    <DialogBody>
    <div className="flex flex-col gap-3 text-xs">
      {remove ? (
        <>
          <p className="m-0 text-[var(--color-text-muted)]">
            Takes the helper and its list of computers off this server. No computer can approve its root commands after this.
          </p>
          <p className="m-0 text-[var(--color-text-muted)]">
            Has an AI agent run as <span className="font-mono">{login}</span>? It could be waiting for the password, or only pretend to
            remove the helper. Then cancel and use “Do it by hand” in the card's menu.
          </p>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={forget} onChange={(e) => setForget(e.target.checked)} />
            Also clear this entry's history
          </label>
        </>
      ) : (
      <p className="m-0 text-[var(--color-text-muted)]">
        Installs on <span className="font-mono">{login}</span>{passwordSaved && !root ? " with the password saved in this entry" : ""}.
        Has an AI agent already run as {login}? Then cancel and use “By hand…” on the card: it could be waiting for the password.
      </p>
      )}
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
      {!remove && (
        <>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={tell} onChange={(e) => setTell(e.target.checked)} />
            Tell AI agents on this server how to ask for root
          </label>
          <SudoDisclosure title="What they are told">
            <pre className="m-0 whitespace-pre-wrap text-[var(--color-text-muted)]">{AGENT_NOTE}</pre>
            <p className="m-0 mt-2 text-[var(--color-text-muted)]">Added to Claude Code's system file and to Codex's file for {login}. Uninstalling takes it out again.</p>
          </SudoDisclosure>
        </>
      )}
      {failed && (
        <>
          <div role="alert" className="flex items-start gap-2 rounded-md border border-[var(--color-danger,#dc2626)] bg-[color-mix(in_srgb,var(--color-danger,#dc2626)_12%,transparent)] px-3 py-2.5 text-[var(--color-text)]">
            <CircleX size={16} aria-hidden className="shrink-0 text-[var(--color-danger,#dc2626)]" />
            <span><strong>{remove ? "Not removed." : "Not installed."}</strong> {why}</span>
          </div>
          {rest.join("").trim() && <ServerSaid text={rest.join("\n")} />}
        </>
      )}
      {children}
    </div>
    </DialogBody>
    <DialogFooter divided start={helloOn && (
      <button type="button" onClick={() => { setTyping(!typing); setMaster(""); }}
              className="cursor-pointer border-0 bg-transparent p-0 text-xs text-[var(--color-accent)] underline">
        {typing ? "Use Windows Hello" : "Use master password"}
      </button>
    )}>
      <DialogButton cancel disabled={busy} onClick={onCancel}>Cancel</DialogButton>
      <DialogButton variant={remove ? "danger" : "primary"} disabled={!ready} loading={busy}
                    loadingText={remove ? "Removing…" : "Installing…"} onClick={() => void install()}>
        {remove
          ? hello ? "Remove with Windows Hello" : "Remove from server"
          : hello ? "Install with Windows Hello" : "Install on server"}
      </DialogButton>
    </DialogFooter>
    </>
  );
}

function ServerSaid({ text }: { text: string }) {
  return (
    <SudoDisclosure title="What the server said">
      <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap text-[var(--color-text-muted)]">{text}</pre>
    </SudoDisclosure>
  );
}
