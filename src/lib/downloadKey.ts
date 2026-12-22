import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { normalizeKey } from "./sshEntry";

/** A key's comment as a file name: what no system allows becomes "-". Empty when there is nothing usable. */
function fileSafe(comment: string): string {
  return comment.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-").replace(/^[\s.-]+|[\s.-]+$/g, "").slice(0, 100);
}

/** The key's comment, as written on its public line; without one, the name ssh itself would give the file. */
export function keyFileName(side: "private" | "public", publicKey: string, privateKey: string): string {
  const [type = "", , ...comment] = publicKey.trim().split(/\s+/);
  const usual = type === "ssh-rsa" || /BEGIN RSA/.test(privateKey) ? "id_rsa"
    : type.startsWith("ecdsa-") || /BEGIN EC/.test(privateKey) ? "id_ecdsa"
    : "id_ed25519";
  // Only a real one-line public key has a comment there.
  const named = /^(ssh-|ecdsa-|sk-)/.test(type) ? fileSafe(comment.join(" ")) : "";
  const base = named || usual;
  return side === "public" ? `${base}.pub` : base;
}

/** Saves a key where the user says (only they can read it, where the system has file modes). False when cancelled. */
export async function downloadKey(name: string, text: string): Promise<boolean> {
  const path = await save({ defaultPath: name, title: `Save ${name}` });
  if (!path) return false;
  await writeTextFile(path, `${normalizeKey(text).trimEnd()}\n`, { mode: 0o600 });
  return true;
}
