import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Check, Copy, Eye, EyeOff, FolderOpen } from "lucide-react";
import { SettingRow } from "../SettingRow";
import { SettingsGroup } from "../SettingsGroup";
import { Toggle } from "../Toggle";
import { Button } from "../Button";
import { QrCode } from "../QrCode";
import { WebdavSignInDialog } from "./WebdavSignInDialog";
import { toast } from "../../../lib/toast";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { DEFAULT_SHARE_USER, shareErrorMessage, shareLink, shareMode, useShareStore } from "../../../lib/webdavShare";
import type { SettingMeta } from "../../../lib/settingsIndex";

const KW = ["webdav", "phone", "mobile", "share", "local network", "wifi", "lan", "files", "qr"];

/** One value the phone needs: label, the value (the password can be hidden) and a Copy button. */
function Field({ label, value, secret = false }: { label: string; value: string; secret?: boolean }) {
  const { copied, copy } = useCopyToClipboard();
  const [shown, setShown] = useState(false);
  return (
    <div className="flex items-center gap-2 text-[13px]">
      <span className="w-[72px] shrink-0 text-[var(--color-text-muted)]">{label}</span>
      <code className="flex-1 min-w-0 truncate select-all rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-2.5 py-1.5 text-[12.5px]">
        {secret && !shown ? "•".repeat(Math.min(value.length, 16)) : value}
      </code>
      {secret && (
        <Button size="sm" variant="ghost" aria-label={shown ? "Hide password" : "Show password"} icon={shown ? <EyeOff size={13} /> : <Eye size={13} />}
                onClick={() => setShown((s) => !s)} />
      )}
      <Button size="sm" variant="ghost" aria-label={`Copy ${label.toLowerCase()}`} icon={copied ? <Check size={13} /> : <Copy size={13} />}
              onClick={() => void copy(value)}>{copied ? "Copied" : "Copy"}</Button>
    </div>
  );
}

/** The WebDAV section (Settings → WebDAV): share one folder of this computer with a phone on the same Wi-Fi. */
export function WebdavShareSettings() {
  const [editing, setEditing] = useState(false);
  const {
    info, busy, user, pass, upload, manage, https, folder, qrLogin,
    refresh, setLogin, setUpload, setManage, setHttps, setFolder, setQrLogin, openStartDialog, stop, restart,
  } = useShareStore();

  useEffect(() => { void refresh(); }, [refresh]);

  const choose = async () => {
    const picked = await open({ directory: true, multiple: false, defaultPath: folder || undefined });
    if (typeof picked === "string") setFolder(picked);
  };

  /** On asks first (the "Start sharing" dialog); off stops at once. */
  const toggle = async (on: boolean) => {
    if (on) { openStartDialog(); return; }
    try { await stop(); } catch (e) { toast.error(shareErrorMessage(e)); }
  };

  /** The dialog's Save / Update: stores the sign-in, and when sharing is on restarts it so the new one applies. */
  const save = async (u: string, p: string) => {
    setLogin(u, p);
    setEditing(false);
    if (!info) { toast.success("Sign-in saved."); return; }
    try { await restart(folder); toast.success("Sharing restarted. Phones must sign in again."); } catch (e) { toast.error(shareErrorMessage(e)); }
  };

  /** Allows or forbids uploads; a running share restarts so the change applies. */
  const changeUpload = async (on: boolean) => {
    setUpload(on);
    if (!info) return;
    try { await restart(folder); toast.success(on ? "Uploads are on. Phones must sign in again." : "Uploads are off. Phones must sign in again."); } catch (e) { toast.error(shareErrorMessage(e)); }
  };

  /** Allows or forbids renaming, moving and deleting; a running share restarts so the change applies. */
  const changeManage = async (on: boolean) => {
    setManage(on);
    if (!info) return;
    try { await restart(folder); toast.success(on ? "File management is on. Phones must sign in again." : "File management is off. Phones must sign in again."); } catch (e) { toast.error(shareErrorMessage(e)); }
  };

  /** Turns HTTPS on or off; a running share restarts so the change applies. */
  const changeHttps = async (on: boolean) => {
    setHttps(on);
    if (!info) return;
    try { await restart(folder); toast.success(on ? "HTTPS is on. Phones must sign in again." : "HTTPS is off. Phones must sign in again."); } catch (e) { toast.error(shareErrorMessage(e)); }
  };

  const shownUser = info?.username ?? (user || DEFAULT_SHARE_USER);
  const shownPass = info ? "•".repeat(Math.min(info.password.length, 12)) : pass ? "•".repeat(Math.min(pass.length, 12)) : "random";
  const mode = shareMode(info ? info.upload : upload || manage, info ? info.manage : manage);

  return (
    <div className="flex flex-col gap-5">
      <SettingsGroup title="Sharing" description="Open files of this computer on a phone on the same Wi-Fi, in its browser or a WebDAV app.">
        <SettingRow id="share.enabled" label="Share with phone" keywords={[...KW, "server", "turn on", "start", "stop"]}
                    description={info ? `On${info.https ? ", encrypted" : ""}. A phone can: ${mode.toLowerCase()}.` : "Runs only while Notiq is open."}>
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5 text-xs text-[var(--color-text-muted)]" aria-live="polite">
              <span aria-hidden className={`h-2 w-2 rounded-full ${info ? "bg-[var(--color-success)]" : "bg-[var(--color-border)]"}`} />
              {busy ? "Working…" : info ? "Sharing" : "Off"}
            </span>
            <Toggle aria-label="Share with phone" value={!!info} disabled={busy} onChange={(v) => void toggle(v)} />
          </div>
        </SettingRow>

        {info && (
          <div className="px-5 py-4" data-testid="webdav-share-info">
            <div className="flex flex-col gap-5 sm:flex-row">
              <div className="flex shrink-0 flex-col items-center gap-1.5">
                <QrCode value={qrLogin ? shareLink(info) : info.url} label={qrLogin ? "QR code with the address and password" : "QR code with the address"} />
                <span className="text-[11px] text-[var(--color-text-muted)]">Scan with the phone's camera</span>
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-2.5">
                <div>
                  <h4 className="text-[13px] font-semibold">Connect your phone</h4>
                  <p className="mt-0.5 text-xs leading-relaxed text-[var(--color-text-muted)]">
                    Join the same Wi-Fi, then scan the code to browse in the browser{qrLogin ? ", already signed in" : ""}. Or add a WebDAV server in an app (Solid Explorer, Documents, Files, FolderSync…) with these details.
                  </p>
                </div>
                <Field label="Address" value={info.url} />
                <Field label="User name" value={info.username} />
                <Field label="Password" value={info.password} secret />
                {info.https && info.fingerprint && <Field label="Fingerprint" value={info.fingerprint} />}
                {info.https && (
                  <p className="text-[11px] leading-relaxed text-[var(--color-text-muted)]">
                    The phone will say the certificate isn't trusted, because Notiq made it. Open its details, check that the SHA-256 fingerprint matches the one above, then continue.
                  </p>
                )}
                <p className="text-[11px] text-[var(--color-text-muted)]">Windows may ask to allow Notiq through its firewall: allow it on private networks.</p>
              </div>
            </div>
          </div>
        )}
      </SettingsGroup>

      <SettingsGroup title="What is shared" description="A phone can always look at the folder and download from it. Changes here restart a running share.">
        <SettingRow id="share.folder" label="Folder to share"
                    description={`${folder || "No folder picked yet"}${info ? " · Stop sharing to change it." : ""}`}
                    keywords={[...KW, "folder", "directory", "choose", "path"]}
                    modified={!!folder} onReset={() => setFolder("")} disabled={!!info}>
          <Button className="settings-btn" size="sm" icon={<FolderOpen size={12} />} disabled={!!info || busy} onClick={() => void choose()}>Choose…</Button>
        </SettingRow>

        <SettingRow id="share.upload" label="Allow uploads from the phone" keywords={[...KW, "upload", "send", "write", "add files", "camera", "photos"]}
                    description={manage ? "Included in renaming, moving and deleting." : "Add new files and folders. Nothing is replaced."}
                    disabled={manage} modified={!upload && !manage} onReset={() => void changeUpload(true)}>
          <Toggle aria-label="Allow uploads from the phone" value={upload || manage} disabled={busy || manage} onChange={(v) => void changeUpload(v)} />
        </SettingRow>

        <SettingRow id="share.manage" label="Allow renaming, moving and deleting" keywords={[...KW, "manage", "rename", "move", "copy", "delete", "remove", "file manager"]}
                    description="Also allows uploading and copying. A delete can't be undone."
                    modified={manage} onReset={() => void changeManage(false)}>
          <Toggle aria-label="Allow renaming, moving and deleting" value={manage} disabled={busy} onChange={(v) => void changeManage(v)} />
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title="How phones sign in" description="Changing the sign-in or HTTPS restarts a running share, and phones sign in again.">
        <SettingRow id="share.login" label="User name and password" keywords={[...KW, "user name", "username", "password", "login", "custom", "change", "update"]}
                    description={`User name ${shownUser} · password ${shownPass}`}
                    modified={!!user || !!pass} onReset={() => void save("", "")}>
          <Button className="settings-btn" size="sm" disabled={busy} onClick={() => setEditing(true)}>Edit…</Button>
        </SettingRow>

        <SettingRow id="share.https" label="Use HTTPS (encrypted)" keywords={[...KW, "https", "ssl", "tls", "certificate", "encrypt", "secure", "self-signed"]}
                    description="Uses a certificate Notiq makes. The phone warns once; some WebDAV apps refuse it."
                    modified={https} onReset={() => void changeHttps(false)}>
          <Toggle aria-label="Use HTTPS" value={https} disabled={busy} onChange={(v) => void changeHttps(v)} />
        </SettingRow>

        <SettingRow id="share.qr-login" label="Put the password in the QR code"
                    description="Anyone who sees or photographs the QR code can sign in. Off: the phone asks for the password."
                    keywords={[...KW, "password", "ask", "prompt", "scan"]} modified={!qrLogin} onReset={() => setQrLogin(true)}>
          <Toggle aria-label="Put the password in the QR code" value={qrLogin} onChange={setQrLogin} />
        </SettingRow>
      </SettingsGroup>

      {editing && <WebdavSignInDialog user={info?.username ?? user} pass={info?.password ?? pass} running={!!info} onSave={(u, p) => void save(u, p)} onClose={() => setEditing(false)} />}
    </div>
  );
}

const meta = (id: string, group: string, label: string, description: string, extra: string[] = []): SettingMeta =>
  ({ id, section: "share", group, label, description, keywords: [...KW, ...extra] });

/** The searchable settings this section renders (see lib/settingsIndex.ts). */
export const SHARE_INDEX: SettingMeta[] = [
  meta("share.enabled", "Sharing", "Share with phone", "Turns on a WebDAV server on the local network.", ["server", "turn on", "start", "stop"]),
  meta("share.folder", "What is shared", "Folder to share", "The folder of this computer a phone on the same Wi-Fi can open.", ["folder", "directory", "choose"]),
  meta("share.upload", "What is shared", "Allow uploads from the phone", "Add new files and folders. Nothing is replaced.", ["upload", "send", "write", "add files", "camera", "photos"]),
  meta("share.manage", "What is shared", "Allow renaming, moving and deleting", "Rename, move, copy and delete. A delete can't be undone.", ["manage", "rename", "move", "copy", "delete", "remove", "file manager"]),
  meta("share.login", "How phones sign in", "User name and password", "What a phone must enter. Reset gives notiq and a random password.", ["user name", "username", "password", "login", "custom"]),
  meta("share.https", "How phones sign in", "Use HTTPS (encrypted)", "Encrypts the connection with a self-signed certificate.", ["https", "ssl", "tls", "certificate", "encrypt", "secure", "self-signed"]),
  meta("share.qr-login", "How phones sign in", "Put the password in the QR code", "Anyone who sees or photographs the QR code can sign in.", ["password", "ask", "prompt", "scan"]),
];

export const SETTINGS_INDEX: SettingMeta[] = SHARE_INDEX;
