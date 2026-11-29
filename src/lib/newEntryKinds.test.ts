// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { emptySecret, parseSecret, serializeSecret, SECRET_KINDS } from "./secretEntry";
import { DEFAULT_ENTRY_NAME, NEW_ENTRY_OPTIONS } from "./vaultCreate";
import { entryKind } from "./vaultTree";
import { isStructuredExt } from "./entryName";
import { previewRows } from "./entryPreview";
import { copyFields, hasCopyableSecret } from "../quick/rank";

const SECRETS: Record<string, string[]> = {
  database: ["password", "connectionString"],
  cloud: ["password", "secretAccessKey"],
  license: ["licenseKey"],
  wallet: ["seedPhrase", "privateKey", "password", "passphrase"],
};

const filled = (kind: string) => {
  const e = emptySecret(kind, "T");
  for (const f of SECRET_KINDS[kind].fields) e.fields[f.key] = f.type === "select" ? f.options![0] : `value-of-${f.key}`;
  return serializeSecret(e);
};

describe.each(Object.keys(SECRETS))("the %s entry type", (kind) => {
  it("can be made, listed and opened as a form", () => {
    expect(NEW_ENTRY_OPTIONS.map((o) => o.kind)).toContain(kind);
    expect(DEFAULT_ENTRY_NAME[kind as keyof typeof DEFAULT_ENTRY_NAME]).toBeTruthy();
    expect(entryKind({ dir: false, ext: kind })).toBe(kind);
    expect(isStructuredExt(kind)).toBe(true);
    expect(parseSecret(kind, filled(kind)).title).toBe("T");
  });

  it("hides exactly its secret fields", () => {
    const hidden = SECRET_KINDS[kind].fields.filter((f) => f.type === "secret" || f.type === "multiline-secret").map((f) => f.key);
    expect(hidden.sort()).toEqual([...SECRETS[kind]].sort());
    const rows = previewRows(kind, filled(kind));
    for (const key of SECRETS[kind]) expect(rows.find((r) => r.value === `value-of-${key}`)?.secret, key).toBe(true);
  });
});

describe("quick search with the new types", () => {
  it("copies each type's main secret and its name beside it", () => {
    expect(copyFields("database", filled("database"))).toMatchObject({ main: { label: "Password" }, secondary: { label: "Username" } });
    expect(copyFields("cloud", filled("cloud"))).toMatchObject({ main: { label: "Secret access key" }, secondary: { label: "Access key ID" } });
    expect(copyFields("license", filled("license"))).toMatchObject({ main: { label: "License key" }, secondary: { label: "Registered email" } });
  });

  it("never copies a wallet's secrets with a key press", () => {
    const copy = copyFields("wallet", filled("wallet"));
    expect(copy.main).toBeNull();
    expect(copy.secondary?.value).toBe("value-of-address");
    expect(hasCopyableSecret("wallet")).toBe(false);
  });
});
