import { describe, expect, it } from "vitest";
import { keyFileName } from "./downloadKey";

describe("keyFileName", () => {
  it("is the key's comment, made safe for a file name", () => {
    expect(keyFileName("private", "ssh-ed25519 AAAA me@laptop", "")).toBe("me@laptop");
    expect(keyFileName("public", "ssh-ed25519 AAAA prod web: a/b", "")).toBe("prod web- a-b.pub");
    expect(keyFileName("private", "ssh-ed25519 AAAA ../..", "")).toBe("id_ed25519");
  });

  it("falls back to the name ssh would give the file", () => {
    expect(keyFileName("public", "ssh-rsa AAAA", "")).toBe("id_rsa.pub");
    expect(keyFileName("private", "", "BEGIN RSA")).toBe("id_rsa");
    expect(keyFileName("public", "ecdsa-sha2-nistp256 AAAA", "")).toBe("id_ecdsa.pub");
  });
});
