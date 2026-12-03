// Unit tests for the experimental passkey support: passkeys.js (background helpers), passkey-page.js (MAIN-world
// wrapper of navigator.credentials) and passkey-bridge.js (isolated-world bridge), each run in a small fake window.
//   node --test browser-extension/test/
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(dir, f), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- passkeys.js ----------
const ctx = vm.createContext({ URL, TextEncoder, btoa });
vm.runInContext(read("shared.js"), ctx);
vm.runInContext(read("passkeys.js"), ctx);
const PK = ctx.NotiqPasskeys;
const plain = (o) => JSON.parse(JSON.stringify(o));
const b64u = (s) => Buffer.from(s).toString("base64url");

test("passkeys.js defines a frozen NotiqPasskeys", () => {
  assert.ok(PK && Object.isFrozen(PK));
});

test("passkey origins: https domains and http://localhost only", () => {
  assert.deepEqual(plain(PK.passkeyOrigin("https://www.github.com/login")), { origin: "https://www.github.com", host: "www.github.com" });
  assert.deepEqual(plain(PK.passkeyOrigin("http://localhost:8000/x")), { origin: "http://localhost:8000", host: "localhost" });
  for (const bad of ["http://github.com/", "https://1.2.3.4/", "http://127.0.0.1/", "https://[::1]/", "ftp://x.com/", "chrome://settings", "about:blank", "nonsense"]) {
    assert.equal(PK.passkeyOrigin(bad), null, bad);
  }
});

test("RP ID rule: the host or a registrable parent, never a public suffix", () => {
  const ok = [["github.com", "github.com"], ["github.com", "www.github.com"], ["example.co.uk", "login.example.co.uk"],
    ["me.github.io", "me.github.io"], ["localhost", "localhost"]];
  for (const [rp, host] of ok) assert.equal(PK.rpIdValid(rp, host), true, `${rp} for ${host}`);
  const bad = [["com", "github.com"], ["co.uk", "example.co.uk"], ["github.io", "me.github.io"], ["evil.com", "github.com"],
    ["hub.com", "github.com"], ["www.github.com", "github.com"], ["other.github.io", "me.github.io"], ["localhost", "a.localhost"],
    ["GitHub.com", "github.com"], ["", "github.com"], ["github.com.", "github.com"], ["127.0.0.1", "127.0.0.1"], [5, "github.com"]];
  for (const [rp, host] of bad) assert.equal(PK.rpIdValid(rp, host), false, `${rp} for ${host}`);
});

const page = { origin: "https://www.github.com", host: "www.github.com" };
const createOpts = (over = {}) => ({
  challenge: b64u("challenge-1234567"), rp: { id: "github.com", name: "GitHub" },
  user: { id: b64u("user-1"), name: "octo", displayName: "Octo\u0007Cat" }, algs: [-8, -7], exclude: [b64u("old")], credProps: true, ...over,
});

test("create: the client data is built from the frame's origin; the app request is clean", () => {
  const r = plain(PK.appRequest("create", createOpts(), page));
  assert.equal(r.req.op, "passkey_create");
  assert.equal(r.req.origin, "https://www.github.com");
  assert.equal(r.req.rpId, "github.com");
  assert.deepEqual(r.req.user, { id: b64u("user-1"), name: "octo", displayName: "Octo Cat" });
  assert.deepEqual(r.req.exclude, [b64u("old")]);
  const cd = Buffer.from(r.req.clientDataJSON, "base64url").toString();
  assert.equal(cd, `{"type":"webauthn.create","challenge":"${b64u("challenge-1234567")}","origin":"https://www.github.com","crossOrigin":false}`);
  assert.equal(r.clientData, r.req.clientDataJSON);
  assert.equal(r.credProps, true);
  // A missing rp.id means the page's own host.
  assert.equal(PK.appRequest("create", createOpts({ rp: { name: "x" } }), page).req.rpId, "www.github.com");
});

test("create: bad requests never reach the app", () => {
  const bad = [
    createOpts({ rp: { id: "evil.com" } }), createOpts({ rp: { id: "com" } }), createOpts({ challenge: "" }),
    createOpts({ challenge: "a+b/" }), createOpts({ user: { id: "", name: "x" } }), createOpts({ user: null }),
    createOpts({ algs: [-257] }), createOpts({ algs: "x" }), createOpts({ exclude: ["bad id!"] }),
    createOpts({ exclude: Array(65).fill("AA") }), createOpts({ user: { id: b64u("x".repeat(65)) } }), null, [],
  ];
  for (const o of bad) assert.ok(PK.appRequest("create", o, page).error, JSON.stringify(o));
  assert.ok(PK.appRequest("delete", createOpts(), page).error);
});

test("get: RP ID, allow list and client data", () => {
  const r = plain(PK.appRequest("get", { challenge: "AAAA", rpId: "github.com", allow: [b64u("c1")] }, page));
  assert.deepEqual(Object.keys(r.req).sort(), ["allow", "clientDataJSON", "op", "origin", "rpId"]);
  assert.equal(JSON.parse(Buffer.from(r.req.clientDataJSON, "base64url")).type, "webauthn.get");
  assert.ok(PK.appRequest("get", { challenge: "AAAA", rpId: "evil.com" }, page).error);
  assert.equal(PK.appRequest("get", { challenge: "AAAA" }, page).req.rpId, "www.github.com");
});

test("app replies are validated strictly; failures fall back to the browser", () => {
  const sent = PK.appRequest("get", { challenge: "AAAA", rpId: "github.com", allow: ["YQ"] }, page);
  const good = { ok: true, credentialId: "YQ", authenticatorData: "AAAA", signature: "MEUC", userHandle: "dQ" };
  const r = plain(PK.pageResult("get", good, sent));
  const { ok, ...fields } = good;
  assert.equal(ok, true);
  assert.deepEqual(r, { ok: true, credential: { ...fields, clientDataJSON: sent.clientData } });
  assert.equal(r.credential.clientDataJSON, sent.clientData);
  assert.equal(r.credential.credentialId, "YQ");
  // A credential the site didn't allow, or anything malformed, is not handed to the page.
  for (const bad of [{ ...good, credentialId: "Yg" }, { ...good, signature: "" }, { ...good, ok: "true" }, { error: "denied" },
    { error: "no_passkey" }, { error: "app_not_running" }, null]) {
    assert.deepEqual(plain(PK.pageResult("get", bad, sent)), { fallback: true }, JSON.stringify(bad));
  }
  const csent = PK.appRequest("create", createOpts(), page);
  const cgood = { ok: true, credentialId: "YQ", attestationObject: "o2Nm", authenticatorData: "AAAA", publicKey: "MFkw", alg: -7, key: "SECRET" };
  const c = plain(PK.pageResult("create", cgood, csent));
  assert.equal(c.ok, true);
  assert.equal("key" in c.credential, false, "only known fields are passed on");
  assert.equal(c.credential.credProps, true);
  assert.deepEqual(plain(PK.pageResult("create", { error: "excluded" }, csent)), { error: "excluded" });
  assert.deepEqual(plain(PK.pageResult("create", { ...cgood, alg: -257 }, csent)), { fallback: true });
  assert.deepEqual(plain(PK.pageResult("get", { error: "excluded" }, sent)), { fallback: true });
});

test("frames: the top page and same-origin subframes only", () => {
  const top = "https://www.github.com";
  assert.equal(PK.frameOk(0, top, top, null), true);
  assert.equal(PK.frameOk(3, top, top, [top]), true);
  assert.equal(PK.frameOk(3, top, top, [top, top]), true);
  assert.equal(PK.frameOk(3, top, top, null), false, "unknown ancestors (Firefox): browser dialog");
  assert.equal(PK.frameOk(3, top, top, ["https://evil.com", top]), false);
  assert.equal(PK.frameOk(3, "https://login.github.com", top, [top]), false, "same-site but cross-origin");
  assert.equal(PK.frameOk(0, "https://evil.com", top, null), false);
});

// ---------- a fake window for the page script and the bridge ----------
function fakeWindow({ origin = "https://www.github.com", active = true } = {}) {
  const listeners = [];
  const native = { create: [], get: [] };
  class CredentialsContainer {}
  CredentialsContainer.prototype.create = function create(o) { native.create.push(o); return Promise.resolve("native-create"); };
  CredentialsContainer.prototype.get = function get(o) { native.get.push(o); return Promise.resolve("native-get"); };
  class PublicKeyCredential {
    static isUserVerifyingPlatformAuthenticatorAvailable() { return Promise.resolve(win.platformUV === true); }
    static getClientCapabilities() {
      return Promise.resolve({ conditionalGet: true, userVerifyingPlatformAuthenticator: win.platformUV === true, passkeyPlatformAuthenticator: win.platformUV === true });
    }
  }
  class AuthenticatorAttestationResponse {}
  class AuthenticatorAssertionResponse {}
  const win = {
    CredentialsContainer, PublicKeyCredential, AuthenticatorAttestationResponse, AuthenticatorAssertionResponse,
    location: { origin, ancestorOrigins: [] },
    crypto: { randomUUID: () => Math.random().toString(16).slice(2) },
    navigator: { credentials: new CredentialsContainer(), userActivation: { isActive: active } },
    addEventListener: (t, fn) => { if (t === "message") listeners.push(fn); },
    postMessage(data, targetOrigin) {
      assert.equal(targetOrigin, origin);
      const copy = structuredClone(data);
      setTimeout(() => { for (const fn of [...listeners]) fn({ source: win.self, origin, data: structuredClone(copy) }); }, 0);
    },
    // A message from another frame (different source) or another origin.
    inject(data, extra) { for (const fn of [...listeners]) fn({ source: {}, origin, data, ...extra }); },
    native,
    ArrayBuffer, Uint8Array, DOMException, TypeError, Error, Promise, Object, Array, String, Number, Math, JSON, Map, Set,
    btoa, atob, setTimeout, clearTimeout,
  };
  win.window = win;
  win.globalThis = win;
  return win;
}

function loadPage(win) {
  const c = vm.createContext(win);
  win.self = vm.runInContext("globalThis", c); // what `window` is inside the context
  vm.runInContext(read("passkey-page.js"), c);
  return win.navigator.credentials;
}

// The bridge side of the channel, answering each request with `answer(request)`.
// `seen.aborts` collects the page's abort notices. With `ack`, each request is acked at once (like the real bridge).
function fakeBridge(win, answer, { ack = true } = {}) {
  const seen = [];
  seen.aborts = [];
  win.addEventListener("message", (e) => {
    const d = e.data;
    if (e.source !== win.self || !d || d.tag !== "notiq-passkey") return;
    if (d.dir === "abort") { seen.aborts.push(d.id); return; }
    if (d.dir !== "req") return;
    seen.push(d);
    if (ack) win.postMessage({ tag: "notiq-passkey", dir: "ack", id: d.id }, win.location.origin);
    const res = answer(d);
    if (res) win.postMessage({ ...res, tag: "notiq-passkey", dir: "res", id: d.id }, win.location.origin);
  });
  return seen;
}

const bytes = (s) => new TextEncoder().encode(s);
const createArgs = (extra = {}) => ({
  publicKey: {
    challenge: bytes("challenge-1234567"), rp: { id: "github.com", name: "GitHub" },
    user: { id: bytes("user-1"), name: "octo", displayName: "Octo" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }], excludeCredentials: [{ type: "public-key", id: bytes("old") }],
    ...extra,
  },
});

test("page script: non-passkey, conditional and cross-platform requests go straight to the browser", async () => {
  const win = fakeWindow();
  const creds = loadPage(win);
  const seen = fakeBridge(win, () => ({ fallback: true }));
  assert.equal(await creds.get({ password: true }), "native-get");
  assert.equal(await creds.get({ mediation: "conditional", publicKey: { challenge: bytes("x") } }), "native-get");
  assert.equal(await creds.create(createArgs({ authenticatorSelection: { authenticatorAttachment: "cross-platform" } })), "native-create");
  assert.equal(await creds.create({ publicKey: { challenge: bytes("x") } }), "native-create", "malformed: no user");
  assert.equal(seen.length, 0);
});

test("page script: a fallback answer runs the browser's own create with the original options", async () => {
  const win = fakeWindow();
  const creds = loadPage(win);
  const seen = fakeBridge(win, () => ({ fallback: true }));
  const args = createArgs();
  assert.equal(await creds.create(args), "native-create");
  assert.equal(win.native.create[0], args);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].kind, "create");
  assert.equal(seen[0].options.challenge, b64u("challenge-1234567"));
  assert.deepEqual(seen[0].options.exclude, [b64u("old")]);
  assert.deepEqual(seen[0].options.algs, [-7]);
});

test("page script: Notiq's credential is shaped like a PublicKeyCredential", async () => {
  const win = fakeWindow();
  const creds = loadPage(win);
  const cd = b64u('{"type":"webauthn.create"}');
  fakeBridge(win, () => ({ ok: true, credential: { credentialId: b64u("cred"), clientDataJSON: cd, attestationObject: b64u("att"),
    authenticatorData: b64u("auth"), publicKey: b64u("spki"), alg: -7, credProps: true } }));
  const c = await creds.create(createArgs({ extensions: { credProps: true } }));
  assert.ok(c instanceof win.PublicKeyCredential);
  assert.ok(c.response instanceof win.AuthenticatorAttestationResponse);
  assert.equal(c.id, b64u("cred"));
  assert.equal(c.type, "public-key");
  assert.equal(Buffer.from(c.rawId).toString(), "cred");
  assert.equal(Buffer.from(c.response.clientDataJSON).toString(), '{"type":"webauthn.create"}');
  assert.equal(Buffer.from(c.response.attestationObject).toString(), "att");
  assert.equal(Buffer.from(c.response.getAuthenticatorData()).toString(), "auth");
  assert.equal(Buffer.from(c.response.getPublicKey()).toString(), "spki");
  assert.equal(c.response.getPublicKeyAlgorithm(), -7);
  assert.deepEqual(plain(c.getClientExtensionResults()), { credProps: { rk: true } });
  assert.equal(c.toJSON().response.attestationObject, b64u("att"));
  assert.equal(win.native.create.length, 0);
});

test("page script: assertions and the excluded error", async () => {
  const win = fakeWindow();
  const creds = loadPage(win);
  fakeBridge(win, (d) => (d.kind === "get"
    ? { ok: true, credential: { credentialId: "YQ", clientDataJSON: "e30", authenticatorData: "AAAA", signature: "MEUC", userHandle: b64u("user-1") } }
    : { error: "excluded" }));
  const a = await creds.get({ publicKey: { challenge: bytes("abc"), rpId: "github.com", allowCredentials: [{ type: "public-key", id: bytes("a") }] } });
  assert.ok(a.response instanceof win.AuthenticatorAssertionResponse);
  assert.equal(Buffer.from(a.response.userHandle).toString(), "user-1");
  await assert.rejects(creds.create(createArgs()), (e) => e.name === "InvalidStateError");
  assert.equal(win.native.create.length, 0, "an excluded credential does not fall back");
});

test("page script: abort rejects without asking the browser", async () => {
  const win = fakeWindow();
  const creds = loadPage(win);
  fakeBridge(win, () => null); // never answers
  const ac = new AbortController();
  const p = creds.get({ publicKey: { challenge: bytes("abc") }, signal: ac.signal });
  await sleep(5);
  ac.abort();
  await assert.rejects(p, (e) => e.name === "AbortError");
  assert.equal(win.native.get.length, 0);
});

test("page script: answers from other frames or origins are ignored", async () => {
  const win = fakeWindow();
  const creds = loadPage(win);
  let id;
  fakeBridge(win, (d) => { id = d.id; return null; });
  const p = creds.get({ publicKey: { challenge: bytes("abc") } });
  await sleep(5);
  win.inject({ tag: "notiq-passkey", dir: "res", id, ok: true, credential: {} });
  win.inject({ tag: "notiq-passkey", dir: "res", id, fallback: true }, { source: win.self, origin: "https://evil.com" });
  const r = await Promise.race([p, sleep(30).then(() => "pending")]);
  assert.equal(r, "pending");
});

// ---------- passkey-bridge.js ----------
function loadBridge(win, reply) {
  const sent = [];
  win.chrome = { runtime: { lastError: undefined, sendMessage: (msg, cb) => { sent.push(msg); setTimeout(() => cb(reply(msg)), 0); } } };
  const c = vm.createContext(win);
  win.self = vm.runInContext("globalThis", c);
  vm.runInContext(read("passkey-bridge.js"), c);
  return sent;
}
function answers(win) {
  const got = [];
  win.addEventListener("message", (e) => { if (e.data && e.data.dir === "res") got.push(e.data); });
  return got;
}
const req = (over = {}) => ({ tag: "notiq-passkey", dir: "req", id: "get-abc123", kind: "get", options: { challenge: "AAAA" }, ...over });

test("bridge: forwards a request made right after a user gesture and returns the answer", async () => {
  const win = fakeWindow();
  const sent = loadBridge(win, () => ({ ok: true, credential: { credentialId: "YQ" }, extra: "dropped" }));
  const got = answers(win);
  win.postMessage(req(), win.location.origin);
  await sleep(60);
  assert.deepEqual(sent.map(plain), [{ type: "passkey", kind: "get", id: "get-abc123", options: { challenge: "AAAA" }, ancestors: [] }]);
  assert.deepEqual(got.map(plain), [{ ok: true, credential: { credentialId: "YQ" }, tag: "notiq-passkey", dir: "res", id: "get-abc123" }]);
});

test("bridge: no user gesture, bad shapes or other frames never reach the background", async () => {
  const idle = fakeWindow({ active: false });
  const sentIdle = loadBridge(idle, () => ({ ok: true }));
  const gotIdle = answers(idle);
  idle.postMessage(req(), idle.location.origin);
  await sleep(60);
  assert.equal(sentIdle.length, 0);
  assert.deepEqual(gotIdle.map((d) => d.fallback), [true]);

  const win = fakeWindow();
  const sent = loadBridge(win, () => ({ ok: true }));
  const got = answers(win);
  for (const bad of [req({ kind: "delete", id: "delete-1" }), req({ id: "create-1" }), req({ options: null }),
    req({ options: { big: "x".repeat(40000) } })]) win.postMessage(bad, win.location.origin);
  win.postMessage(req({ id: "bad id" }), win.location.origin); // ignored entirely
  win.inject(req({ id: "get-other" })); // another frame
  await sleep(60);
  assert.equal(sent.length, 0);
  assert.equal(got.length, 3, "the request with a malformed id is ignored entirely");
  assert.ok(got.every((d) => d.fallback === true));
});

test("bridge: only `excluded` is passed on as an error; everything else falls back", async () => {
  const win = fakeWindow();
  loadBridge(win, () => ({ error: "excluded" })); // for a get, `excluded` means nothing: fall back
  const got = answers(win);
  win.postMessage(req({ id: "create-1", kind: "create" }), win.location.origin);
  win.postMessage(req({ id: "get-1" }), win.location.origin);
  await sleep(60);
  assert.deepEqual(got.map((d) => [d.id, d.error || (d.fallback && "fallback")]).sort(), [["create-1", "excluded"], ["get-1", "fallback"]]);
});

// ---------- page script: abort, ack, cross-realm buffers, "is there a platform authenticator?" ----------
test("page script: an abort is passed on to the bridge with the request's id", async () => {
  const win = fakeWindow();
  const creds = loadPage(win);
  const seen = fakeBridge(win, () => null); // acks, never answers
  const ac = new AbortController();
  const p = creds.create({ ...createArgs(), signal: ac.signal });
  await sleep(5);
  ac.abort();
  await assert.rejects(p, (e) => e.name === "AbortError");
  await sleep(5);
  assert.deepEqual(seen.aborts, [seen[0].id]);
  assert.equal(win.native.create.length, 0);
});

test("page script: without an ack from the bridge the browser's own create runs", async () => {
  const win = fakeWindow();
  const creds = loadPage(win);
  const seen = fakeBridge(win, () => null, { ack: false }); // the bridge isn't there
  const args = createArgs();
  const t0 = Date.now();
  assert.equal(await creds.create(args), "native-create");
  assert.ok(Date.now() - t0 >= 900, "waited for the ack");
  assert.equal(win.native.create[0], args);
  assert.equal(seen.length, 1);
});

test("page script: an acked request waits past the ack timeout for its answer", async () => {
  const win = fakeWindow();
  const creds = loadPage(win);
  fakeBridge(win, () => null);
  const p = creds.get({ publicKey: { challenge: bytes("abc") } });
  const r = await Promise.race([p, sleep(1200).then(() => "pending")]);
  assert.equal(r, "pending");
  assert.equal(win.native.get.length, 0);
});

test("page script: buffers from another realm (an iframe's ArrayBuffer) are accepted", async () => {
  const win = fakeWindow();
  const creds = loadPage(win);
  const seen = fakeBridge(win, () => ({ fallback: true }));
  const foreign = vm.runInNewContext("new Uint8Array([99, 104, 97, 108]).buffer"); // "chal"
  assert.equal(foreign instanceof ArrayBuffer, false, "really from another realm");
  await creds.get({ publicKey: { challenge: foreign, rpId: "github.com" } });
  assert.equal(seen.length, 1, "went to Notiq, not straight to the browser");
  assert.equal(seen[0].options.challenge, b64u("chal"));
  // Not a buffer at all: the browser handles it (and rejects it).
  const before = win.native.get.length;
  await creds.get({ publicKey: { challenge: { byteLength: 4 } } });
  assert.equal(win.native.get.length, before + 1);
  assert.equal(seen.length, 1);
});

test("isUVPAA: true when the browser has one, else Notiq's answer for this frame", async () => {
  const setup = (answer, platformUV = false) => {
    const win = fakeWindow();
    win.platformUV = platformUV;
    loadPage(win);
    const seen = fakeBridge(win, (d) => (d.kind === "caps" ? answer : null));
    return { win, seen };
  };
  let { win, seen } = setup({ ok: true, available: true });
  assert.equal(await win.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(), true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].kind, "caps");
  assert.ok(seen[0].id.startsWith("caps-"));
  // A yes is kept for the page.
  assert.equal(await win.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(), true);
  assert.equal(seen.length, 1);

  ({ win, seen } = setup({ ok: true, available: false }));
  assert.equal(await win.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(), false);
  ({ win, seen } = setup({ fallback: true }));
  assert.equal(await win.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(), false);

  ({ win, seen } = setup({ ok: true, available: false }, true));
  assert.equal(await win.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(), true);
  assert.equal(seen.length, 0, "the browser's own yes needs no question");
});

test("getClientCapabilities: the platform-authenticator flags only; conditional mediation untouched", async () => {
  const win = fakeWindow();
  loadPage(win);
  fakeBridge(win, (d) => (d.kind === "caps" ? { ok: true, available: true } : null));
  assert.deepEqual(plain(await win.PublicKeyCredential.getClientCapabilities()),
    { conditionalGet: true, userVerifyingPlatformAuthenticator: true, passkeyPlatformAuthenticator: true });
  const no = fakeWindow();
  loadPage(no);
  fakeBridge(no, (d) => (d.kind === "caps" ? { ok: true, available: false } : null));
  assert.deepEqual(plain(await no.PublicKeyCredential.getClientCapabilities()),
    { conditionalGet: true, userVerifyingPlatformAuthenticator: false, passkeyPlatformAuthenticator: false });
});

// ---------- bridge: ack, caps, abort ----------
test("bridge: acks every request at once; caps needs no gesture and passes only a yes/no", async () => {
  const win = fakeWindow({ active: false });
  const sent = loadBridge(win, (m) => (m.type === "passkey_caps" ? { available: true, extra: "x" } : { ok: true }));
  const all = [];
  win.addEventListener("message", (e) => { if (e.data && e.data.dir !== "req") all.push(plain(e.data)); });
  win.postMessage({ tag: "notiq-passkey", dir: "req", id: "caps-1", kind: "caps", options: {} }, win.location.origin);
  await sleep(60);
  assert.deepEqual(sent.map(plain), [{ type: "passkey_caps", ancestors: [] }]);
  assert.deepEqual(all, [{ tag: "notiq-passkey", dir: "ack", id: "caps-1" },
    { ok: true, available: true, tag: "notiq-passkey", dir: "res", id: "caps-1" }]);
});

test("bridge: an abort is forwarded only for a request it forwarded, once", async () => {
  const win = fakeWindow();
  const sent = loadBridge(win, () => null);
  win.chrome.runtime.sendMessage = (msg) => { sent.push(msg); }; // the background never answers here
  win.postMessage({ tag: "notiq-passkey", dir: "abort", id: "get-never" }, win.location.origin);
  win.postMessage(req(), win.location.origin);
  await sleep(20);
  win.inject({ tag: "notiq-passkey", dir: "abort", id: "get-abc123" }); // another frame: ignored
  win.postMessage({ tag: "notiq-passkey", dir: "abort", id: "get-abc123" }, win.location.origin);
  win.postMessage({ tag: "notiq-passkey", dir: "abort", id: "get-abc123" }, win.location.origin);
  await sleep(20);
  assert.deepEqual(sent.map((m) => [m.type, m.id]), [["passkey", "get-abc123"], ["passkey_abort", "get-abc123"]]);
});

// ---------- background.js: the passkey part, in a fake service worker ----------
function event() {
  const fns = [];
  return { addListener: (fn) => fns.push(fn), fire: (...a) => fns.map((fn) => fn(...a)) };
}
function storageArea(init = {}) {
  const data = { ...init };
  return {
    data,
    async get(keys) {
      if (keys === null || keys === undefined) return { ...data };
      if (typeof keys === "string") return keys in data ? { [keys]: data[keys] } : {};
      if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]]));
      return Object.fromEntries(Object.entries(keys).map(([k, d]) => [k, k in data ? data[k] : d]));
    },
    async set(o) { Object.assign(data, JSON.parse(JSON.stringify(o))); },
    async remove(keys) { for (const k of [].concat(keys)) delete data[k]; },
  };
}
const EXT_ID = "notiq-test-id";
function bootWorker({ local = {} } = {}) {
  const ports = [];
  const oneShot = [];
  const onMessage = event(), onRemoved = event(), onUpdated = event();
  const chrome = {
    runtime: {
      id: EXT_ID, lastError: undefined, onMessage, getManifest: () => ({ version: "0.0.0-test" }),
      getURL: (p) => `chrome-extension://${EXT_ID}/${p}`,
      sendNativeMessage: (_h, msg, cb) => { oneShot.push(plain(msg)); queueMicrotask(() => cb({ ok: true })); },
      connectNative: (host) => {
        const p = { host, sent: [], disconnected: false, onMessage: event(), onDisconnect: event(),
          postMessage(m) { p.sent.push(plain(m)); }, disconnect() { p.disconnected = true; } };
        ports.push(p);
        return p;
      },
    },
    storage: { session: storageArea(), local: storageArea(local), onChanged: event() },
    tabs: { onRemoved, onUpdated, query: async () => [], sendMessage: () => {} },
    commands: { onCommand: event() },
    action: { openPopup: async () => {} },
  };
  // Timers never fire here (the 150 s wait is not under test).
  const ctx = vm.createContext({ chrome, crypto: globalThis.crypto, URL, TextEncoder, btoa, queueMicrotask, console,
    setTimeout: () => 0, clearTimeout: () => {} });
  vm.runInContext(read("shared.js"), ctx);
  vm.runInContext(read("passkeys.js"), ctx);
  vm.runInContext(read("background.js"), ctx);
  const sender = ({ tabId = 7, url = "https://www.github.com/login", frameId = 0, incognito = false, documentId } = {}) =>
    ({ id: EXT_ID, url, frameId, documentId, tab: { id: tabId, url, active: true, incognito } });
  // A content-script message; resolves with the answer, or "none" when nobody answers.
  const send = (msg, from = {}) => new Promise((resolve) => {
    let async = false;
    for (const r of onMessage.fire(msg, sender(from), (x) => resolve(plain(x)))) if (r === true) async = true;
    if (!async) setTimeout(() => resolve("none"), 20);
  });
  return { ports, oneShot, send, onRemoved, onUpdated };
}
const getMsg = (id = "get-abc123") => ({ type: "passkey", kind: "get", id, options: { challenge: "AAAA", rpId: "github.com", allow: [] }, ancestors: null });
const GOOD_GET = { ok: true, credentialId: "YQ", authenticatorData: "AAAA", signature: "MEUC", userHandle: "" };
const settle = () => sleep(10);
const cancelsOf = (sw) => sw.oneShot.filter((m) => m.op === "passkey_cancel");

test("worker: a request goes over a native port with a fresh cancel token, one per tab", async () => {
  const sw = bootWorker();
  const first = sw.send(getMsg());
  await settle();
  assert.equal(sw.ports.length, 1);
  const req1 = sw.ports[0].sent[0];
  assert.equal(req1.op, "passkey_get");
  assert.equal(req1.origin, "https://www.github.com");
  assert.match(req1.cancel, /^[0-9a-f]{32}$/);
  assert.equal(JSON.stringify(req1).includes("get-abc123"), false, "the page's id never reaches the app");
  // The tab's slot is taken: a second request falls back at once.
  assert.deepEqual(await sw.send(getMsg("get-second")), { fallback: true });
  sw.ports[0].onMessage.fire(GOOD_GET);
  const r = await first;
  assert.equal(r.ok, true);
  assert.equal(sw.ports[0].disconnected, true, "one reply, then the port is closed");
  // Free again, with a new token.
  const again = sw.send(getMsg("get-third"));
  await settle();
  assert.notEqual(sw.ports[1].sent[0].cancel, req1.cancel);
  sw.ports[1].onMessage.fire(GOOD_GET);
  assert.equal((await again).ok, true);
});

test("worker: a host that goes away answers fallback and frees the slot", async () => {
  const sw = bootWorker();
  const p = sw.send(getMsg());
  await settle();
  sw.ports[0].onDisconnect.fire();
  assert.deepEqual(await p, { fallback: true });
  const next = sw.send(getMsg("get-next"));
  await settle();
  assert.equal(sw.ports.length, 2);
  sw.ports[1].onMessage.fire(GOOD_GET);
  await next;
});

test("worker: an abort frees the slot at once and cancels the app request with the worker's token", async () => {
  const sw = bootWorker();
  const pending = sw.send(getMsg());
  await settle();
  const token = sw.ports[0].sent[0].cancel;
  assert.deepEqual(await sw.send({ type: "passkey_abort", id: "get-abc123" }), { ok: true });
  assert.deepEqual(await pending, { fallback: true });
  assert.equal(sw.ports[0].disconnected, true);
  await settle();
  assert.deepEqual(cancelsOf(sw).map((m) => m.cancel), [token]);
  // The slot is free: the next click goes to Notiq again.
  const next = sw.send(getMsg("get-next"));
  await settle();
  assert.equal(sw.ports.length, 2);
  sw.ports[1].onMessage.fire(GOOD_GET);
  assert.equal((await next).ok, true);
});

test("worker: another tab, another frame or a wrong id cannot cancel a request", async () => {
  const sw = bootWorker();
  const pending = sw.send(getMsg(), { documentId: "doc-1" });
  await settle();
  assert.deepEqual(await sw.send({ type: "passkey_abort", id: "get-abc123" }, { tabId: 8, documentId: "doc-1" }), { ok: false });
  assert.deepEqual(await sw.send({ type: "passkey_abort", id: "get-abc123" }, { frameId: 3, documentId: "doc-1" }), { ok: false });
  assert.deepEqual(await sw.send({ type: "passkey_abort", id: "get-other" }, { documentId: "doc-1" }), { ok: false });
  assert.deepEqual(await sw.send({ type: "passkey_abort", id: "get-abc123" }, { documentId: "doc-2" }), { ok: false }, "a later document");
  // A token never comes from the page.
  assert.deepEqual(await sw.send({ type: "passkey_abort", id: "get-abc123", cancel: "f".repeat(32) }, { tabId: 8 }), { ok: false });
  await settle();
  assert.equal(cancelsOf(sw).length, 0);
  assert.equal(sw.ports[0].disconnected, false);
  sw.ports[0].onMessage.fire(GOOD_GET);
  assert.equal((await pending).ok, true);
});

test("worker: closing the tab, reloading it or leaving the site cancels; a same-origin URL change does not", async () => {
  let sw = bootWorker();
  let p = sw.send(getMsg());
  await settle();
  sw.onRemoved.fire(7, {});
  assert.deepEqual(await p, { fallback: true });
  await settle();
  assert.equal(cancelsOf(sw).length, 1);

  sw = bootWorker();
  p = sw.send(getMsg());
  await settle();
  sw.onUpdated.fire(9, { status: "loading" }); // another tab
  sw.onUpdated.fire(7, { title: "x" });
  sw.onUpdated.fire(7, { status: "loading", url: "https://www.github.com/settings/security" }); // same site (pushState)
  await settle();
  assert.equal(cancelsOf(sw).length, 0);
  sw.onUpdated.fire(7, { status: "loading" }); // reload
  assert.deepEqual(await p, { fallback: true });
  await settle();
  assert.equal(cancelsOf(sw).length, 1);

  sw = bootWorker();
  p = sw.send(getMsg());
  await settle();
  sw.onUpdated.fire(7, { status: "loading", url: "https://evil.example/" });
  assert.deepEqual(await p, { fallback: true });
});

test("worker: caps says yes only where a request would be taken", async () => {
  const caps = { type: "passkey_caps", ancestors: null };
  assert.deepEqual(await bootWorker().send(caps), { available: true });
  assert.deepEqual(await bootWorker({ local: { passkeys: false } }).send(caps), { available: false }, "setting off");
  assert.deepEqual(await bootWorker().send(caps, { incognito: true }), { available: false }, "private window, not allowed");
  assert.deepEqual(await bootWorker({ local: { incognitoAllowed: true } }).send(caps, { incognito: true }), { available: true });
  assert.deepEqual(await bootWorker().send(caps, { url: "http://github.com/" }), { available: false }, "not https");
  assert.deepEqual(await bootWorker().send(caps, { frameId: 2 }), { available: false }, "subframe with unknown ancestors");
});

test("worker: an abort or a closed tab right after the request, before its checks finish, still cancels it", async () => {
  for (const giveUp of [(sw) => sw.send({ type: "passkey_abort", id: "get-abc123" }), (sw) => sw.onRemoved.fire(7, {})]) {
    const sw = bootWorker();
    const pending = sw.send(getMsg());
    await giveUp(sw); // no settle: the worker is still checking the frame
    assert.deepEqual(await pending, { fallback: true });
    await settle();
    assert.equal(sw.ports.length, 0, "the app is never asked");
  }
});
