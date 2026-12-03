import { useState } from "react";
import { FingerprintPattern, Trash2 } from "lucide-react";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { useAnnouncer, useListFocus } from "./ListEditor";
import { useEntryContext } from "./entryContext";
import { setEntryEditing } from "../../lib/entryUi";
import { useAppStore } from "../../store";
import { passkeyLabel, withoutPasskey, type StoredPasskey } from "../../lib/passkeyEntry";

const fmtDate = (ms: number) => (ms > 0 ? new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");

/**
 * Passkeys saved on this login through the browser extension (experimental). Read-only: site, user and date;
 * a passkey can only be removed here (its private key is never shown). Remove is offered while viewing too: it
 * switches the entry to Edit mode, and saving makes it final. It does not remove the passkey from the site's
 * account settings.
 */
export function PasskeysList({ value, onChange }: { value: StoredPasskey[]; onChange: (next: StoredPasskey[]) => void }) {
  const entry = useEntryContext();
  const [doomed, setDoomed] = useState<StoredPasskey | null>(null);
  const { rootRef, focusAfter } = useListFocus();
  const { announce, region } = useAnnouncer();
  const askToRemove = (p: StoredPasskey) => {
    if (entry?.readOnly) {
      useAppStore.getState().makeTabPermanent(entry.tabId);
      setEntryEditing(entry.tabId, true);
    }
    setDoomed(p);
  };
  // The live region stays mounted so "Passkey removed" is still read when the last one goes.
  if (!value.length) return region;
  return (
    <div ref={rootRef}>
      {region}
      <span className="block text-xs mb-1 text-[var(--color-text-muted)]">Passkeys (experimental)</span>
      <ul className="flex flex-col gap-1" aria-label="Passkeys">
        {value.map((p) => (
          <li key={`${p.rpId} ${p.credentialId}`} data-list-row
              className="flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm bg-[var(--color-bg-tertiary)] border border-[var(--color-border)]">
            <FingerprintPattern size={14} className="shrink-0 text-[var(--color-text-muted)]" aria-hidden />
            <span className="flex-1 min-w-0 flex flex-col">
              <span className="truncate">{p.rpId}</span>
              <span className="truncate text-xs text-[var(--color-text-muted)]">
                {[passkeyLabel(p), fmtDate(p.created) && `added ${fmtDate(p.created)}`].filter(Boolean).join(" · ")}
              </span>
            </span>
            <Button size="sm" variant="danger" icon={<Trash2 size={13} />} className="shrink-0"
                    aria-label={`Remove the passkey for ${passkeyLabel(p)} on ${p.rpId}`} onClick={() => askToRemove(p)}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
      {doomed && (
        <ConfirmDialog
          title="Remove passkey?"
          message={`The passkey for ${passkeyLabel(doomed)} on ${doomed.rpId} is removed when this item is saved. Until then, Cancel keeps it. The site still lists it, so remove it in the site's security settings too.`}
          confirmLabel="Remove"
          danger
          onConfirm={() => {
            const i = value.indexOf(doomed);
            onChange(withoutPasskey(value, doomed.rpId, doomed.credentialId));
            setDoomed(null);
            focusAfter({ index: Math.max(0, i), selector: "button" });
            announce(`Passkey for ${doomed.rpId} removed. Save to keep the change`);
          }}
          onCancel={() => setDoomed(null)}
        />
      )}
    </div>
  );
}
