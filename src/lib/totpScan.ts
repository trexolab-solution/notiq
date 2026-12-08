import { vaultList, vaultMkdir, vaultReadFile, vaultWriteFile, VAULT_CHANGED_EVENT } from "./vault";
import { childNames, joinRel, nameError, normRel, toFull, uniqueName } from "./vaultTree";
import { emptyLogin, LOGIN_EXT, parseLogin, secretFromOtpauth, serializeLogin } from "./loginEntry";
import { defaultLoginName, LOGINS_FOLDER, vaultRoot, type LoginMatch } from "./autofill";

/**
 * A 2FA QR code the browser extension found on a page (autofill_scan.rs): the link arrives in the main window,
 * which asks where to keep it. Only the setup key is stored, in the login's "2FA" field.
 */

/** What the main window receives: the active tab's host and the `otpauth://totp/…` link. */
export interface ScannedTotp { host: string; uri: string }

/** The issuer and account a link names ("GitHub", "alice@example.com"), for the dialog. */
export function otpauthLabel(uri: string): { issuer: string; account: string } {
  try {
    const u = new URL(uri);
    const label = decodeURIComponent(u.pathname.replace(/^\/+/, ""));
    const [a, b] = label.includes(":") ? [label.slice(0, label.indexOf(":")), label.slice(label.indexOf(":") + 1)] : ["", label];
    return { issuer: (u.searchParams.get("issuer") || a).trim(), account: b.trim() };
  } catch { return { issuer: "", account: "" }; }
}

/** Puts the link's key into `target` (replacing any 2FA key it had), or into a new login under Logins/. */
export async function saveScannedTotp(scan: ScannedTotp, target: LoginMatch | null, name?: string): Promise<"added" | "created"> {
  const secret = secretFromOtpauth(scan.uri);
  if (!secret) throw new Error("That QR code doesn't hold a 2FA key.");
  let result: "added" | "created";
  if (target) {
    const cur = parseLogin((await vaultReadFile(target.path)).content);
    await vaultWriteFile(target.path, serializeLogin({ ...cur, totp: secret }), LOGIN_EXT);
    result = "added";
  } else {
    const { issuer, account } = otpauthLabel(scan.uri);
    const root = await vaultRoot();
    const items = await vaultList();
    if (!items.some((i) => i.dir && normRel(i.rel).toLowerCase() === LOGINS_FOLDER.toLowerCase())) await vaultMkdir(toFull(root, LOGINS_FOLDER));
    const base = name !== undefined && !nameError(name) ? name.trim() : defaultLoginName(issuer, scan.host || "2FA");
    const unique = uniqueName(base, childNames(items, LOGINS_FOLDER));
    await vaultWriteFile(
      toFull(root, joinRel(LOGINS_FOLDER, `${unique}.nqv`)),
      serializeLogin({ ...emptyLogin(unique), url: scan.host ? `https://${scan.host}` : "", username: account, totp: secret }),
      LOGIN_EXT,
    );
    result = "created";
  }
  window.dispatchEvent(new Event(VAULT_CHANGED_EVENT));
  const { useAppStore } = await import("../store");
  await useAppStore.getState().refreshVaultTabs();
  return result;
}
