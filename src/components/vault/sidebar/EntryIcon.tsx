import { Cloud, CreditCard, Database, FileKey2, FileText, ScrollText, Wallet, Folder, FolderOpen, IdCard, KeyRound, KeySquare, ListChecks, Server, Wifi } from "lucide-react";
import type { EntryKind } from "../../../lib/vaultTree";
import { useSiteIcons } from "../../../lib/siteIcons";

const LABEL: Record<EntryKind, string> = {
  folder: "Folder", note: "Secure note", login: "Login", ssh: "SSH / server", secret: "API key / secret",
  card: "Payment card", wifi: "Wi-Fi network", codes: "Recovery codes", identity: "Identity",
  cert: "Certificate / key file", database: "Database", cloud: "Cloud account", license: "Software license",
  wallet: "Crypto wallet",
};
export const kindLabel = (k: EntryKind) => LABEL[k];

/** Icon for a vault entry type, tinted per kind (see .vt-row-icon.k-* in vault.css). */
export function EntryIcon({ kind, open = false, size = 14, rel, host }: {
  kind: EntryKind; open?: boolean; size?: number;
  /** A login may show its website's icon: found by the vault list's rel, or by host. */
  rel?: string; host?: string;
}) {
  const picture = useSiteIcons((s) => (kind === "login" ? s.icons[host ?? s.hosts[rel?.toLowerCase() ?? ""] ?? ""] : undefined));
  if (picture) return <img src={picture} alt="" aria-hidden width={size} height={size} className="vt-row-icon vt-site-icon" />;
  const cls = `vt-row-icon k-${kind}`;
  const p = { size, className: cls, strokeWidth: 1.9, "aria-hidden": true } as const;
  switch (kind) {
    case "folder": return open ? <FolderOpen {...p} /> : <Folder {...p} />;
    case "login":  return <KeyRound {...p} />;
    case "ssh":    return <Server {...p} />;
    case "secret": return <KeySquare {...p} />;
    case "card":   return <CreditCard {...p} />;
    case "wifi":   return <Wifi {...p} />;
    case "codes":  return <ListChecks {...p} />;
    case "identity": return <IdCard {...p} />;
    case "cert":   return <FileKey2 {...p} />;
    case "database": return <Database {...p} />;
    case "cloud":  return <Cloud {...p} />;
    case "license": return <ScrollText {...p} />;
    case "wallet": return <Wallet {...p} />;
    default:       return <FileText {...p} />;
  }
}
