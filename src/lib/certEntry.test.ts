import { describe, expect, it } from "vitest";
import {
  entryExpiry, exportName, expiryText, inspectMessage, isCertFile, isDefaultCertName, mergeDetails, parseDetails,
  serializeDetails, withDetails, type FileDetails,
} from "./certEntry";
import { emptySecret, parseSecret, serializeSecret, SECRET_KINDS } from "./secretEntry";
import { entryKind } from "./vaultTree";
import { isStructuredExt } from "./entryName";
import { secretDetails } from "./entryDetails";

const DAY = 86_400_000;
const NOW = new Date(2030, 0, 10, 12).getTime();
const cert = (days: number, id = "a") => ({
  alias: "upload", subject: "CN=Demo", issuer: "CN=Demo", notBeforeMs: NOW - DAY, notAfterMs: NOW + days * DAY,
  sha1: "AA:BB", sha256: `CC:${id}`, selfSigned: true,
});
const file = (id: string, days: number): FileDetails => ({ id, name: `${id}.p12`, format: "pkcs12", hasPrivateKey: true, truncated: false, certs: [cert(days, id)] });
const entry = (fields: Record<string, string>, title = "Key") => ({ ...emptySecret("cert", title), fields });

describe("certificate entries", () => {
  it("is an entry type of its own", () => {
    expect(entryKind({ dir: false, ext: "cert" })).toBe("cert");
    expect(isStructuredExt("cert")).toBe(true);
    expect(SECRET_KINDS.cert.fields.filter((f) => f.type === "secret").map((f) => f.key)).toEqual(["password", "keyPassword"]);
  });

  it("keeps stored details, and drops anything that isn't one", () => {
    const stored = serializeDetails([file("a", 100)]);
    expect(parseDetails(stored)).toEqual([file("a", 100)]);
    for (const bad of ["", "not json", "{}", "[1,null]", '[{"id":"x","format":"zip"}]']) expect(parseDetails(bad)).toEqual([]);
    expect(parseDetails('[{"id":"x","format":"pem","certs":[{"subject":"no fingerprint"}]}]')[0].certs).toEqual([]);
    expect(serializeDetails([])).toBe("");
  });

  it("drops removed files, takes new readings, and keeps the old one when a file can't be read now", () => {
    const merged = mergeDetails([file("gone", 1), file("kept", 2), file("again", 3)], [{ id: "kept" }, { id: "again" }, { id: "unread" }], [file("again", 9)]);
    expect(merged).toEqual([file("kept", 2), file("again", 9)]);
  });

  it("warns about the earliest date among the certificates read from its files", () => {
    const two = entry({ certDetails: serializeDetails([file("a", 400), file("b", 12)]) });
    expect(entryExpiry(two, NOW)).toMatchObject({ state: "soon", days: 12 });
    expect(entryExpiry(entry({ certDetails: serializeDetails([file("a", 30)]) }), NOW)!.state).toBe("ok");
    expect(entryExpiry(entry({ certDetails: serializeDetails([file("a", -1)]) }), NOW)!.state).toBe("expired");
    expect(entryExpiry(entry({}), NOW)).toBeNull();
    expect(expiryText({ atMs: NOW + 1000, days: 0, state: "soon" })).toContain("Expires today");
    expect(SECRET_KINDS.cert.fields.map((f) => f.key)).not.toContain("expiry");
  });

  it("names a new entry after its first file, and never renames one the user named", () => {
    const files = [{ id: "a", name: "notiq-phone.p12" }];
    const fresh = withDetails(serializeSecret(emptySecret("cert", "New certificate 2")), files, [file("a", 100)])!;
    expect(parseSecret("cert", fresh).title).toBe("notiq-phone");
    expect(parseDetails(parseSecret("cert", fresh).fields.certDetails)).toHaveLength(1);
    expect(withDetails(fresh, files, [file("a", 100)])).toBeNull(); // nothing new: nothing to save
    const named = withDetails(serializeSecret(emptySecret("cert", "Release key")), files, [file("a", 100)])!;
    expect(parseSecret("cert", named).title).toBe("Release key");
    expect(isDefaultCertName("New certificate of the server")).toBe(false);
  });

  it("sees no change when the same details come back in another order of keys", () => {
    const files = [{ id: "a", name: "a.p12" }];
    const read = file("a", 100);
    const stored = withDetails(serializeSecret(entry({}, "K")), files, [read])!;
    const reordered: FileDetails = { certs: read.certs, truncated: false, hasPrivateKey: true, format: "pkcs12", name: read.name, id: "a" };
    expect(withDetails(stored, files, [reordered])).toBeNull();
    expect(withDetails(stored, files, [])).toBeNull(); // a read that failed changes nothing either
  });

  it("fills the key alias from the file, keeps a typed one, and drops one whose file is gone", () => {
    const files = [{ id: "a", name: "a.p12" }];
    const alias = (content: string) => parseSecret("cert", content).fields.alias;
    const filled = withDetails(serializeSecret(entry({}, "K")), files, [file("a", 100)])!;
    expect(alias(filled)).toBe("upload");
    expect(alias(withDetails(serializeSecret(entry({ alias: "mine" }, "K")), files, [file("a", 100)])!)).toBe("mine");
    expect(alias(withDetails(filled, [], [])!)).toBe("");
    // an entry saved before the alias was filled gets it on the next look, with the same details
    const old = serializeSecret(entry({ certDetails: serializeDetails([file("a", 100)]) }, "K"));
    expect(alias(withDetails(old, files, [file("a", 100)])!)).toBe("upload");
    // a file with a private key names the key, whatever the order of the files
    const trust: FileDetails = { ...file("b", 100), hasPrivateKey: false, certs: [{ ...cert(100, "b"), alias: "root-ca" }] };
    expect(alias(withDetails(serializeSecret(entry({}, "K")), [{ id: "b", name: "b.jks" }, ...files], [trust, file("a", 100)])!)).toBe("upload");
  });

  it("puts the two passwords side by side in a group of their own", () => {
    const passwords = SECRET_KINDS.cert.fields.filter((f) => f.group === "Passwords");
    expect(passwords.map((f) => [f.key, f.width])).toEqual([["password", "half"], ["keyPassword", "half"]]);
  });

  it("names a saved public part with nothing a file system refuses", () => {
    expect(exportName("upload", "certificate")).toBe("upload-certificate.pem");
    expect(exportName('../a:b*?"<>|\\c', "publicKey")).toBe("a b c-public-key.pem");
    expect(exportName(" .. ", "certificate")).toBe("certificate-certificate.pem");
  });

  it("changes only the details: passwords and other fields stay as typed", () => {
    const typed = serializeSecret(entry({ password: "typed-by-user", usedFor: "signing", notes: "keep" }, "K"));
    const after = parseSecret("cert", withDetails(typed, [{ id: "a", name: "a.p12" }], [file("a", 5)])!);
    expect(after.fields).toMatchObject({ password: "typed-by-user", usedFor: "signing", notes: "keep" });
  });

  it("never shows the stored details as a raw field, and keeps passwords marked secret", () => {
    const rows = secretDetails(entry({ password: "pw", certDetails: serializeDetails([file("a", 5)]) })).rows;
    expect(rows.map((r) => r.id)).toEqual(["password"]);
    expect(rows[0].secret).toBe(true);
  });

  it("looks into certificate and keystore files only, and explains each failure", () => {
    expect(["a.P12", "b.pfx", "c.jks", "d.keystore", "e.pem", "f.crt", "g.cer", "h.der", "i.key"].every(isCertFile)).toBe(true);
    expect(["a.txt", "b.ppk", "c.pub", "noext"].some(isCertFile)).toBe(false);
    expect(inspectMessage("CERT_WRONG_PASSWORD")).toContain("doesn't open");
    expect(inspectMessage("CERT_UNREADABLE")).toContain("The file itself is kept");
  });
});
