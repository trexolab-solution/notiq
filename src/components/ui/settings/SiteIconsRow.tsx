import { useEffect, useState } from "react";
import { SettingRow } from "../SettingRow";
import { Toggle } from "../Toggle";
import { toast } from "../../../lib/toast";
import { setSiteIconsEnabled, siteIconsEnabled } from "../../../lib/siteIcons";

export const SITE_ICONS_DESCRIPTION = "Show each login's website icon. Off by default: the sites asked, and your network, can tell which sites you have logins for.";

/** "Site icons": off until turned on, and turned on only while the vault is unlocked. */
export function SiteIconsRow({ unlocked }: { unlocked: boolean }) {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    siteIconsEnabled().then((v) => { if (!cancelled) setOn(v === true); }).catch(() => { /* not the desktop app */ });
    return () => { cancelled = true; };
  }, []);

  const change = async (next: boolean) => {
    setBusy(true);
    try {
      await setSiteIconsEnabled(next);
      setOn(next);
    } catch (e) {
      toast.error(e === "VAULT_LOCKED" ? "Unlock the vault to turn on site icons." : "Couldn't change site icons.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingRow id="vault.icons.site-icons" label="Site icons" description={SITE_ICONS_DESCRIPTION}
                keywords={["favicon", "website icon", "logo", "privacy", "network"]} modified={on} onReset={() => void change(false)}>
      <Toggle aria-label="Site icons" value={on} disabled={busy || (!on && !unlocked)} onChange={(v) => void change(v)} />
    </SettingRow>
  );
}
