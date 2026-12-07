import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { newSnippetId, serializeSnippets, type Snippet } from "../../lib/snippets";

const area = "w-full min-h-[2.25rem] rounded-md border border-[var(--color-border)] bg-[var(--color-bg-secondary)] px-2.5 py-1.5 font-mono text-[12.5px] leading-relaxed text-[var(--color-text)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]/40 resize-y";

/**
 * Rows of saved commands: a name (optional) and the command (several lines run one after another).
 * `onChange` gets the whole list on every edit; rows with no command are dropped when saved.
 */
export function SnippetListEditor({ value, onChange, readOnly = false, empty }: {
  value: Snippet[];
  onChange: (next: Snippet[]) => void;
  readOnly?: boolean;
  empty?: string;
}) {
  const [focusId, setFocusId] = useState<string | null>(null);
  // Rows being typed are kept here: what is stored leaves out a row until it has a command.
  const [rows, setRows] = useState(value);
  useEffect(() => { setRows((cur) => (serializeSnippets(cur) === serializeSnippets(value) ? cur : value)); }, [value]);
  const set = (next: Snippet[]) => { setRows(next); onChange(next); };
  const update = (id: string, patch: Partial<Snippet>) => set(rows.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const add = () => { const s = { id: newSnippetId(), name: "", command: "" }; setFocusId(s.id); set([...rows, s]); };
  return (
    <div className="flex flex-col gap-2" data-snippet-editor="">
      {rows.length === 0 && <p className="text-xs text-[var(--color-text-muted)]">{empty ?? "No snippets yet."}</p>}
      {rows.map((s, i) => (
        <div key={s.id} className="flex items-start gap-2 rounded-lg border border-[var(--color-border)] p-2" data-snippet-row="">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Input aria-label={`Snippet ${i + 1} name`} placeholder="Name (optional), e.g. Restart nginx" value={s.name} readOnly={readOnly}
                   maxLength={120} onChange={(e) => update(s.id, { name: e.target.value })} />
            <textarea aria-label={`Snippet ${i + 1} command`} placeholder="sudo systemctl restart nginx" value={s.command} readOnly={readOnly}
                      rows={Math.min(6, Math.max(1, s.command.split("\n").length))} spellCheck={false} className={area}
                      autoFocus={focusId === s.id} onChange={(e) => update(s.id, { command: e.target.value })} />
          </div>
          {!readOnly && (
            <Button size="sm" variant="ghost" className="!p-0 h-7 w-7 justify-center hover:!text-[var(--color-danger)]" aria-label={`Remove snippet ${s.name || i + 1}`}
                    onClick={() => set(rows.filter((x) => x.id !== s.id))} icon={<Trash2 size={13} />} />
          )}
        </div>
      ))}
      {!readOnly && (
        <div><Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={add}>Add snippet</Button></div>
      )}
    </div>
  );
}
