import { useState } from "react";
import { sudoDeviceChange, sudoDevices, type SudoDevice } from "../../lib/sudo";

const link = "cursor-pointer border-0 bg-transparent p-0 text-[var(--color-accent)] underline disabled:cursor-default disabled:opacity-50";

/** The computers one server takes approvals from, each with its own key. */
export function SudoDevices({ path, code }: { path: string; code: string }) {
  const [devices, setDevices] = useState<SudoDevice[] | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const act = async (what: string, run: () => Promise<unknown>) => {
    setBusy(what);
    setError("");
    try {
      await run();
      setDevices(await sudoDevices(path));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  };
  const listed = !!devices?.some((d) => d.this);

  return (
    <details className="text-xs" onToggle={(e) => { if (e.currentTarget.open && !devices && !busy) void act("list", async () => {}); }}>
      <summary className="cursor-pointer text-[var(--color-text-muted)]">Computers that can approve</summary>
      {/* The list says which one is this computer; on its own only while this one isn't in it. */}
      {!listed && <p className="m-0 mt-1 text-[var(--color-text-muted)]">This computer's code: <span className="font-mono text-[var(--color-text)]">{code}</span></p>}
      {busy === "list" && <p className="m-0 mt-1">Reading from the server…</p>}
      {devices && (
        <ul className="m-0 mt-1 list-none p-0">
          {devices.map((d) => (
            <li key={d.key} className="flex items-center justify-between gap-2 border-t border-[var(--color-border)] py-1">
              <span>{d.name || "Added at install"} <span className="font-mono">{d.code}</span>{d.this ? " (this computer)" : ""}</span>
              {devices.length > 1 && (
                <button type="button" className={link} disabled={!!busy} onClick={() => void act(d.key, () => sudoDeviceChange(path, d.key))}>
                  {busy === d.key ? "Waiting for approval…" : "Remove"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {devices && !listed && (
        <>
          <p className="m-0 mt-1">
            This computer can't approve here yet. Open Notiq on one that can, turn watching on for this server, then ask:
          </p>
          <button type="button" className={link} disabled={!!busy} onClick={() => void act("add", () => sudoDeviceChange(path, null))}>
            {busy === "add" ? "Waiting for approval on the other computer…" : "Ask to add this computer"}
          </button>
        </>
      )}
      {devices && <p className="m-0 mt-1 text-[var(--color-text-muted)]">As the server's login account reports it.</p>}
      {devices && devices.length > 1 && (
        <p className="m-0 mt-1 text-[var(--color-text-muted)]">
          Removing a lost computer isn't enough if it has your vault: change the server's passwords too.
        </p>
      )}
      {error && <p role="alert" className="m-0 mt-1 whitespace-pre-wrap text-[var(--color-danger,#dc2626)]">{error}</p>}
    </details>
  );
}
