// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const { isEntryContent, typeForMovedFile, typeOfStored } = await import("./entryContent");
const { emptySecret, serializeSecret, SECRET_KINDS } = await import("./secretEntry");
const { emptyLogin, serializeLogin } = await import("./loginEntry");
const { emptyCodes, serializeCodes } = await import("./recoveryCodes");
const { vaultReadFile } = await import("./vault");

const PLAIN = ["-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n", "MIT License\n\nCopyright", "[database]\nhost=x",
  '{"title":"a config of some app"}', "[1,2]", "42", "null", '"text"'];

describe("plain files that end in an entry type's name", () => {
  it("keeps every entry Notiq writes as that entry", () => {
    for (const kind of Object.keys(SECRET_KINDS)) expect(typeOfStored(kind, serializeSecret(emptySecret(kind, "x"))), kind).toBe(kind);
    expect(typeOfStored("login", serializeLogin(emptyLogin("x")))).toBe("login");
    expect(typeOfStored("codes", serializeCodes(emptyCodes("x")))).toBe("codes");
    expect(isEntryContent("cert", "")).toBe(true);
  });

  it("opens anything else with such a name as text", () => {
    for (const kind of ["cert", "license", "database", "cloud", "wallet", "secret"]) {
      for (const text of PLAIN) expect(typeOfStored(kind, text), `${kind}: ${text}`).toBe("txt");
    }
    expect(typeOfStored("CERT", PLAIN[0])).toBe("txt");
    expect(typeOfStored("login", "user: me")).toBe("txt");
  });

  it("leaves notes and other files alone", () => {
    for (const ext of ["md", "txt", "json", "pem", "excalidraw"]) expect(typeOfStored(ext, PLAIN[0])).toBe(ext);
  });

  it("never gives a moved file an entry type, whatever is in it", () => {
    for (const ext of ["cert", "license", "database", "cloud", "wallet", "login", "codes", "ssh", "Cert"]) expect(typeForMovedFile(ext)).toBe("txt");
    expect(typeForMovedFile("md")).toBe("md");
    expect(typeForMovedFile("pem")).toBe("pem");
  });

  it("is applied to everything read from the vault", async () => {
    invoke.mockResolvedValueOnce({ ext: "cert", content: PLAIN[0] });
    await expect(vaultReadFile("/v/server.nqv")).resolves.toEqual({ ext: "txt", content: PLAIN[0] });
    const entry = serializeSecret(emptySecret("cert", "k"));
    invoke.mockResolvedValueOnce({ ext: "cert", content: entry });
    await expect(vaultReadFile("/v/k.nqv")).resolves.toEqual({ ext: "cert", content: entry });
  });
});
