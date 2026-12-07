import { useEffect, useState } from "react";
import { useOpenSshInTerminal } from "../vault/sidebar/useOpenSshInTerminal";
import { useVaultStore } from "../../store/vaultStore";
import { vaultErrorMessage, vaultList } from "../../lib/vault";
import { ensureVaultDir } from "../../lib/vaultDir";
import { matchSshEntry, onSshLink } from "../../lib/sshLinks";
import { toast } from "../../lib/toast";

/**
 * Opens the saved server an `ssh://Name` link in a note points at, in the terminal: the entry with that name (any
 * case, or the same slug, like "trexolab-vps" for "Trexolab VPS"). Mounted once; renders the sign-in choice when
 * the server has both a key and a password.
 */
export function SshLinkHost() {
  const [root, setRoot] = useState("");
  const ssh = useOpenSshInTerminal(root);
  useEffect(() => { ensureVaultDir().then(setRoot).catch(() => { /* no vault yet */ }); }, []);
  useEffect(() => onSshLink((name) => {
    void (async () => {
      if (!(await useVaultStore.getState().ensureUnlocked())) return;
      try {
        if (!root) return; // the vault folder isn't known yet (it is looked up when the app starts)
        const rel = matchSshEntry(name, await vaultList());
        if (!rel) { toast.error(`No saved server named “${name.slice(0, 80)}” in your vault.`); return; }
        await ssh.open(rel);
      } catch (e) { toast.error(vaultErrorMessage(e)); }
    })();
  }), [root, ssh]);
  return <>{ssh.dialog}</>;
}
