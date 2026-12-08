import { useCallback, useEffect, useState } from "react";
import { FileText, KeyRound, Lock, Server, Unlock } from "lucide-react";
import { CommandPalette, type Command } from "./CommandPalette";
import { useVaultStore } from "../../store/vaultStore";
import { vaultList } from "../../lib/vault";
import { ensureVaultDir } from "../../lib/vaultDir";
import { openEntry } from "../vault/sidebar/actions";
import { requestSshLink } from "../../lib/sshLinks";
import { markSteps } from "../../lib/onboarding";
import { matchItems, switchItems, type SwitchItem } from "../../lib/quickSwitch";

const KIND_LABEL: Record<string, string> = {
  md: "Note", login: "Login", ssh: "Server", secret: "API key", card: "Card", wifi: "Wi-Fi", database: "Database", cloud: "Cloud",
  license: "License", wallet: "Wallet", cert: "Certificate", identity: "Identity", passkey: "Passkey",
};

function iconOf(ext: string) {
  if (ext === "md") return <FileText size={14} />;
  if (ext === "ssh") return <Server size={14} />;
  if (ext === "login") return <KeyRound size={14} />;
  return <Lock size={14} />;
}

/**
 * The quick switcher (Ctrl+K, or Ctrl+Shift+P): the command palette, plus, as you type, the vault's notes and
 * entries and the saved servers. A server opens in the terminal; anything else opens in a tab. Only names are
 * listed, and only while the vault is unlocked.
 */
export function QuickSwitcher({ commands, queryCommands, onClose }: {
  commands: Command[];
  queryCommands?: (query: string) => Command[];
  onClose: () => void;
}) {
  const unlocked = useVaultStore((s) => s.unlocked);
  const [vault, setVault] = useState<{ root: string; items: SwitchItem[] } | null>(null);
  useEffect(() => { markSteps(["switcher"]); }, []);

  useEffect(() => {
    if (!unlocked) { setVault(null); return; }
    let gone = false;
    void (async () => {
      try {
        const root = await ensureVaultDir();
        const items = switchItems(await vaultList());
        if (!gone) setVault({ root, items });
      } catch { /* no vault */ }
    })();
    return () => { gone = true; };
  }, [unlocked]);

  const query = useCallback((q: string): Command[] => {
    const extra = queryCommands ? queryCommands(q) : [];
    if (!vault) {
      return q.trim().length >= 2 && !unlocked
        ? [...extra, { id: "vault:unlock-to-search", label: "Unlock the vault to search it too", group: "Vault", icon: <Unlock size={14} />,
            run: () => { void useVaultStore.getState().ensureUnlocked(); } }]
        : extra;
    }
    const found = matchItems(vault.items, q);
    const servers: Command[] = found.filter((i) => i.ext === "ssh").map((i) => ({
      id: `server:${i.rel}`, label: i.name, group: "Servers", hint: i.folder || undefined, icon: <Server size={14} />, trailing: "Terminal",
      run: () => requestSshLink(i.rel.replace(/\.nqv$/i, "")),
    }));
    const entries: Command[] = found.map((i) => ({
      id: `vault:${i.rel}`, label: i.name, group: "Vault", hint: [KIND_LABEL[i.ext] ?? "", i.folder].filter(Boolean).join(" · ") || undefined,
      icon: iconOf(i.ext), run: () => { void openEntry(vault.root, i.rel); },
    }));
    return [...extra, ...servers, ...entries];
  }, [queryCommands, vault, unlocked]);

  return <CommandPalette commands={commands} queryCommands={query} onClose={onClose} />;
}
