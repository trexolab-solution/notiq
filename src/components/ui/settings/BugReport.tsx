import { useCallback, useEffect, useState } from "react";
import { Bug, Check, Copy, Trash2 } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Button } from "../Button";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { bugReport, clearErrorLog, ISSUES_URL, readErrorLog } from "../../../lib/errorLog";

const entriesIn = (log: string) => log.split("\n").filter((l) => /^\[\d+\] /.test(l)).length;

/**
 * Settings → About → "Report a bug": the local error log (errors and crashes, kept on this PC only), with "Copy
 * report" (version, system and the newest entries) and "Report a bug", which opens a new GitHub issue to paste it
 * into. Nothing is sent by Notiq.
 */
export function BugReport() {
  const [log, setLog] = useState<string | null>(null);
  const { copied, copy } = useCopyToClipboard();
  const load = useCallback(() => { readErrorLog().then(setLog).catch(() => setLog("")); }, []);
  useEffect(load, [load]);

  const n = log ? entriesIn(log) : 0;
  const tail = log ? log.trimEnd().split("\n").slice(-12).join("\n") : "";
  return (
    <div className="flex flex-col gap-2 min-w-0" data-bug-report="">
      <p className="text-xs text-[var(--color-text-muted)]">
        {log === null ? "Reading the error log…" : n ? `${n} error${n === 1 ? "" : "s"} recorded on this PC.` : "No errors recorded. Nice."}
        {" "}The log stays on this PC; Notiq never sends it. Your home folder is shown as ~.
      </p>
      {n > 0 && (
        <pre aria-label="Newest errors" className="max-h-40 overflow-auto rounded-md border border-[var(--color-border)] bg-[var(--color-bg-secondary)] p-2 font-mono text-[11px] leading-snug whitespace-pre-wrap break-all">
          {tail}
        </pre>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button className="settings-btn" size="sm" icon={copied ? <Check size={13} /> : <Copy size={13} />}
                onClick={() => void copy(bugReport(log ?? ""))}>{copied ? "Copied" : "Copy report"}</Button>
        <Button className="settings-btn" size="sm" variant="primary" icon={<Bug size={13} />}
                onClick={() => { void copy(bugReport(log ?? "")); void openUrl(ISSUES_URL).catch(() => {}); }}>Report a bug</Button>
        {n > 0 && (
          <Button className="settings-btn" size="sm" variant="ghost" icon={<Trash2 size={13} />}
                  onClick={() => { void clearErrorLog().then(load); }}>Clear log</Button>
        )}
      </div>
      <p className="text-[11px] text-[var(--color-text-muted)]">“Report a bug” copies the report and opens a new issue on GitHub: paste it there, read it first, and add what happened.</p>
    </div>
  );
}
