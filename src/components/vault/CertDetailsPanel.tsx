import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Download } from "lucide-react";
import { save } from "@tauri-apps/plugin-dialog";
import { Button } from "../ui/Button";
import { toast } from "../../lib/toast";
import { Section, fieldLabel } from "./EntryParts";
import { CopyIconButton } from "./CopyIconButton";
import { InlineLoading } from "../ui/Loading";
import { useAppStore } from "../../store";
import { setEntryEditing, useEntryUi } from "../../lib/entryUi";
import { trackTabWork } from "../../lib/tabWork";
import { isVaultPath, VAULT_CHANGED_EVENT, vaultAttachList, vaultCertExport, vaultCertInspect, vaultErrorMessage, vaultReadFile } from "../../lib/vault";
import {
  CERT_EXT, expiryAt, expiryText, exportName, FORMAT_LABEL, inspectMessage, isCertFile, mergeDetails, parseDetails, withDetails,
  type CertInfo, type Expiry, type FileDetails, type PublicPart,
} from "../../lib/certEntry";
import { parseSecret } from "../../lib/secretEntry";
import type { Tab } from "../../types";

/** How long after the last key in the password field the files are tried again. */
export const RETRY_AFTER_TYPING_MS = 700;

interface AttachedFile { id: string; name: string }

/** The tab as it is now (a save can rename the entry, so its path is read again every time). */
const tabNow = (id: string) => useAppStore.getState().tabs.find((t) => t.id === id);

/** How long to wait while another file is being read, and how often to ask. */
export const BUSY_WAIT_MS = 500;
const BUSY_TRIES = 60;

/**
 * True when a tab without edits still shows what the vault holds. After a sync the vault can be ahead of the tab for
 * a moment; saving the tab then would undo what just arrived.
 */
async function showsStored(tabId: string): Promise<boolean> {
  const tab = tabNow(tabId);
  if (!tab?.filePath) return false;
  try {
    const stored = await vaultReadFile(tab.filePath);
    return stored.content === tabNow(tabId)?.content;
  } catch {
    return false;
  }
}

/** Keeps what was read in the entry. In view mode it is saved at once, as adding a file is. */
async function keep(tabId: string, files: AttachedFile[], read: FileDetails[]): Promise<void> {
  const first = tabNow(tabId);
  if (!first || first.vaultLocked || withDetails(first.content, files, read) === null) return;
  if (!first.isDirty && !(await showsStored(tabId))) return;
  const tab = tabNow(tabId);
  if (!tab || tab.vaultLocked) return;
  const next = withDetails(tab.content, files, read);
  if (next === null) return;
  const hadEdits = !!tab.isDirty;
  const editing = !!useEntryUi.getState().editing[tabId];
  useAppStore.getState().updateTabContent(tabId, next);
  // With edits under way, the details are saved with them, by the user's own Save.
  if (hadEdits) return;
  if (await useAppStore.getState().saveTabToFile(tabId, { automatic: true })) {
    if (editing) setEntryEditing(tabId, true); // saving the details doesn't end the user's editing
  }
}

export function ExpiryNotice({ expiry }: { expiry: Expiry }) {
  const color = expiry.state === "expired" ? "var(--color-danger)" : expiry.state === "soon" ? "var(--color-warning, #d29922)" : "var(--color-text-muted)";
  return (
    <span className="inline-flex items-center gap-1" style={{ color }} data-expiry={expiry.state}>
      {expiry.state !== "ok" && <AlertTriangle size={12} aria-hidden="true" />}
      {expiryText(expiry)}
    </span>
  );
}

function Row({ label, value, mono, copy }: { label: string; value: string; mono?: boolean; copy?: boolean }) {
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <dt className={fieldLabel}>{label}</dt>
        <dd className={`text-sm break-all ${mono ? "font-mono text-[12px]" : ""}`}>{value}</dd>
      </div>
      {copy && <CopyIconButton value={value} label={label} />}
    </div>
  );
}

function Certificate({ cert, now, onExport }: { cert: CertInfo; now: number; onExport?: (part: PublicPart) => Promise<void> }) {
  const [saving, setSaving] = useState<PublicPart | null>(null);
  const run = async (part: PublicPart) => {
    if (!onExport || saving) return;
    setSaving(part);
    try { await onExport(part); } finally { setSaving(null); }
  };
  const from = new Date(cert.notBeforeMs).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  return (
    <dl className="flex flex-col gap-2.5 rounded-md border border-[var(--color-border)] p-3">
      {cert.alias && <Row label="Alias" value={cert.alias} copy />}
      <Row label="Issued to" value={cert.subject || "(no name)"} />
      <Row label="Issued by" value={cert.selfSigned ? "Itself (self-signed)" : cert.issuer || "(no name)"} />
      <div>
        <dt className={fieldLabel}>Validity</dt>
        <dd className="text-sm">
          <ExpiryNotice expiry={expiryAt(cert.notAfterMs, now)} />
          <span className="text-[var(--color-text-muted)]"> · from {from}</span>
        </dd>
      </div>
      <Row label="SHA-1" value={cert.sha1} mono copy />
      <Row label="SHA-256" value={cert.sha256} mono copy />
      {onExport && (
        <div>
          <dt className={fieldLabel}>Export public part (.pem)</dt>
          <dd className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" icon={<Download size={13} />} disabled={!!saving} onClick={() => void run("certificate")}>Certificate</Button>
            <Button size="sm" icon={<Download size={13} />} disabled={!!saving} onClick={() => void run("publicKey")}>Public key</Button>
          </dd>
        </div>
      )}
    </dl>
  );
}

/**
 * What the entry's certificate and keystore files say. The files are read on this PC (never sent anywhere) when they
 * are added and when the file password changes; what was read is kept in the entry.
 */
export function CertDetailsPanel({ tab }: { tab: Tab }) {
  const entry = useMemo(() => parseSecret(CERT_EXT, tab.content), [tab.content]);
  const password = entry.fields.password ?? "";
  const stored = useMemo(() => parseDetails(entry.fields.certDetails), [entry.fields.certDetails]);

  const [files, setFiles] = useState<AttachedFile[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [reading, setReading] = useState(false);
  // Shown at once: saving may have to wait (see `showsStored`).
  const [latest, setLatest] = useState<FileDetails[]>([]);
  const run = useRef(0);

  const reload = useCallback(async () => {
    const path = tabNow(tab.id)?.filePath;
    if (!path || !isVaultPath(path)) return;
    try {
      const list = (await vaultAttachList(path)).map((a) => ({ id: a.id, name: a.name }));
      setFiles((old) => (JSON.stringify(old) === JSON.stringify(list) ? old : list));
      setListError(null);
    } catch (e) {
      // Not knowing the files is not the same as having none: what was read before stays.
      setListError(vaultErrorMessage(e));
    }
  }, [tab.id]);

  useEffect(() => {
    void reload();
    const on = () => { void reload(); };
    window.addEventListener(VAULT_CHANGED_EVENT, on);
    return () => window.removeEventListener(VAULT_CHANGED_EVENT, on);
  }, [reload, tab.filePath]);

  // The password as it was a moment ago, so a file isn't tried at every key.
  const [settled, setSettled] = useState(password);
  useEffect(() => {
    const t = setTimeout(() => setSettled(password), RETRY_AFTER_TYPING_MS);
    return () => clearTimeout(t);
  }, [password]);

  useEffect(() => {
    if (files === null) return;
    const my = ++run.current;
    void (async () => {
      const read: FileDetails[] = [];
      const failed: Record<string, string> = {};
      const wanted = files.filter((f) => isCertFile(f.name));
      if (wanted.length) setReading(true);
      for (const f of wanted) {
        const path = tabNow(tab.id)?.filePath;
        if (!path || my !== run.current) return;
        for (let tries = 1; ; tries++) {
          try {
            read.push({ ...(await vaultCertInspect(path, f.id, settled)), id: f.id, name: f.name });
          } catch (e) {
            if (String(e) === "CERT_BUSY" && tries < BUSY_TRIES) {
              await new Promise((r) => setTimeout(r, BUSY_WAIT_MS));
              if (my !== run.current) return;
              continue;
            }
            failed[f.id] = String(e).startsWith("CERT_") ? inspectMessage(String(e)) : vaultErrorMessage(e);
          }
          break;
        }
      }
      if (my !== run.current) return;
      setMessages(failed);
      setLatest(read);
      setReading(false);
      await trackTabWork(tab.id, keep(tab.id, files, read));
    })();
    return () => { run.current++; };
  }, [files, settled, tab.id]);

  const exportPublic = async (fileId: string, cert: CertInfo, part: PublicPart) => {
    const label = part === "certificate" ? "certificate" : "public key";
    try {
      const dest = await save({
        defaultPath: exportName(cert.alias ?? entry.title, part), title: `Save the ${label}`,
        filters: [{ name: "PEM file", extensions: ["pem", "crt", "cer"] }],
      });
      const path = tabNow(tab.id)?.filePath;
      if (!dest || !path) return;
      // The save dialog already asked about replacing an existing file.
      await vaultCertExport(path, fileId, password, cert.sha256, part, dest);
      toast.success(`Saved the ${label}`);
    } catch (e) {
      toast.error(`Couldn't save the ${label}: ${String(e).startsWith("CERT_") ? inspectMessage(String(e)) : vaultErrorMessage(e)}`);
    }
  };

  const now = Date.now();
  const shown = files === null ? stored : mergeDetails(stored, files, latest);
  const unread = (files ?? []).filter((f) => messages[f.id] && !shown.some((s) => s.id === f.id));
  const stale = (files ?? []).filter((f) => messages[f.id] && shown.some((s) => s.id === f.id));

  return (
    <Section title="Certificate details" hint="Read from the files on this PC. Nothing is checked against an issuer.">
      <div className="flex flex-col gap-3" aria-live="polite">
        {reading && <InlineLoading label="Reading the file…" />}
        {listError && <p role="alert" className="text-xs text-[var(--color-danger)]">{listError}</p>}
        {files?.length === 0 && (
          <p className="text-xs text-[var(--color-text-muted)]">
            Add a certificate or key file above (.p12, .pfx, .jks, .pem, .crt, .cer, .der). Its details appear here.
          </p>
        )}
        {unread.map((f) => (
          <p key={f.id} className="text-xs text-[var(--color-text-muted)]"><strong className="font-medium">{f.name}:</strong> {messages[f.id]}</p>
        ))}
        {shown.map((file) => (
          <div key={file.id} className="flex flex-col gap-2">
            <p className="text-xs text-[var(--color-text-muted)]">
              <strong className="font-medium text-[var(--color-text)]">{file.name}</strong> · {FORMAT_LABEL[file.format]}
              {file.hasPrivateKey ? " · contains a private key" : ""}
            </p>
            {stale.some((s) => s.id === file.id) && (
              <p className="text-xs text-[var(--color-text-muted)]">Shown as read earlier. {messages[file.id]}</p>
            )}
            {file.certs.length === 0 && <p className="text-xs text-[var(--color-text-muted)]">No certificate in this file.</p>}
            {file.certs.map((c) => (
              <Certificate key={c.sha256} cert={c} now={now}
                           onExport={files?.some((f) => f.id === file.id) ? (part) => exportPublic(file.id, c, part) : undefined} />
            ))}
            {file.truncated && <p className="text-xs text-[var(--color-text-muted)]">Only the first certificates are shown.</p>}
          </div>
        ))}
      </div>
    </Section>
  );
}
