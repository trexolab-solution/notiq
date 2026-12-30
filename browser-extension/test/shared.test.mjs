// Unit tests for browser-extension/shared.js (theme validation, suggestion logic, same-site rule, handshake).
//   node --test browser-extension/test/
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "shared.js"), "utf8");
const ctx = vm.createContext({ URL }); // URL: present in every extension context
vm.runInContext(src, ctx);
const NS = ctx.NotiqShared;

const GOOD = {
  id: "one-dark", mode: "dark", bg: "#282c34", bgSecondary: "#21252B", bgTertiary: "#3a3f4b", text: "#abb2bf",
  textMuted: "#5c6370", border: "#3e4451", primary: "#61afef", primaryText: "#0b0d10", danger: "#e06c75", success: "#98c379",
};
const plain = (o) => JSON.parse(JSON.stringify(o));

test("shared.js defines a frozen, non-writable NotiqShared", () => {
  assert.ok(NS && Object.isFrozen(NS));
  assert.equal(Reflect.set(ctx, "NotiqShared", null), false);
  assert.equal(ctx.NotiqShared, NS);
  vm.runInContext(src, ctx); // loading twice is harmless
  assert.equal(ctx.NotiqShared, NS);
});

test("validateTheme accepts a full theme and normalises colours", () => {
  const t = plain(NS.validateTheme(GOOD));
  assert.equal(t.bgSecondary, "#21252b");
  assert.deepEqual(Object.keys(t).sort(), ["id", "mode", ...NS.COLOR_KEYS].sort());
  assert.equal(plain(NS.validateTheme({ ...GOOD, mode: "light" })).mode, "light");
});

test("validateTheme drops unknown keys instead of copying them", () => {
  const t = NS.validateTheme({ ...GOOD, css: "body{display:none}", __proto__x: 1 });
  assert.ok(t);
  assert.equal("css" in t, false);
  assert.equal("__proto__x" in t, false);
});

test("validateTheme rejects bad input", () => {
  const bad = [
    null, undefined, "dark", 42, [], [GOOD],
    { ...GOOD, mode: "auto" }, { ...GOOD, mode: "Dark" }, { ...GOOD, mode: undefined },
    { ...GOOD, id: "" }, { ...GOOD, id: "x".repeat(65) }, { ...GOOD, id: "one dark" }, { ...GOOD, id: "a/b" },
    { ...GOOD, id: 7 }, { ...GOOD, id: "<script>" },
    { ...GOOD, bg: "#fff" }, { ...GOOD, bg: "#12345g" }, { ...GOOD, bg: "#1234567" }, { ...GOOD, bg: "red" },
    { ...GOOD, bg: "rgb(0,0,0)" }, { ...GOOD, bg: "#000000;background:url(x)" }, { ...GOOD, bg: " #000000" },
    { ...GOOD, bg: "#000000\n" }, { ...GOOD, primary: "var(--x)" }, { ...GOOD, text: 0x123456 }, { ...GOOD, success: null },
  ];
  for (const k of NS.COLOR_KEYS) { const t = { ...GOOD }; delete t[k]; bad.push(t); }
  const many = { ...GOOD };
  for (let i = 0; i < 40; i++) many[`k${i}`] = 1;
  bad.push(many);
  for (const b of bad) assert.equal(NS.validateTheme(b), null, JSON.stringify(b));
});

test("validateTheme ignores inherited properties", () => {
  const proto = { ...GOOD };
  assert.equal(NS.validateTheme(Object.create(proto)), null);
});

test("resolveTheme falls back to OS-matched defaults", () => {
  assert.equal(NS.resolveTheme(null, true).mode, "dark");
  assert.equal(NS.resolveTheme(null, false).mode, "light");
  assert.equal(NS.resolveTheme({ ...GOOD, bg: "nope" }, false).id, "notiq-light");
  assert.equal(NS.resolveTheme(GOOD, false).id, "one-dark");
  for (const t of Object.values(NS.DEFAULT_THEMES)) assert.ok(NS.validateTheme(t), t.id);
});

test("applyTheme sets one validated custom property at a time", () => {
  const props = [];
  const attrs = {};
  const elem = { style: { setProperty: (k, v) => props.push([k, v]) }, setAttribute: (k, v) => { attrs[k] = v; } };
  NS.applyTheme(elem, { ...GOOD, bg: "#000000;color:red" }, true); // invalid -> default dark
  assert.deepEqual(Object.fromEntries(props)["--nq-bg"], NS.DEFAULT_THEMES.dark.bg);
  props.length = 0;
  NS.applyTheme(elem, GOOD, true);
  const m = Object.fromEntries(props);
  assert.equal(m["--nq-bg"], "#282c34");
  assert.equal(m["--nq-on-primary"], "#0b0d10");
  assert.equal(m["color-scheme"], "dark");
  assert.equal(attrs["data-nq-mode"], "dark");
  for (const [k, v] of props) {
    if (k === "color-scheme") continue;
    assert.match(k, /^--nq-[a-z0-9-]+$/);
    assert.match(v, /^#[0-9a-f]{6}$/);
  }
  assert.equal(props.length, NS.COLOR_KEYS.length + 1);
});

test("themeReplyAction: set / clear / keep", () => {
  assert.deepEqual(plain(NS.themeReplyAction({ ok: true, theme: GOOD })), { action: "set", theme: plain(NS.validateTheme(GOOD)) });
  assert.deepEqual(plain(NS.themeReplyAction({ ok: true, theme: null })), { action: "clear" });
  assert.deepEqual(plain(NS.themeReplyAction({ error: "unknown_op" })), { action: "clear" }); // older app
  for (const e of ["no_host", "app_not_running", "timeout", "no_reply"]) {
    assert.deepEqual(plain(NS.themeReplyAction({ error: e })), { action: "keep" }, e);
  }
  for (const r of [null, undefined, "x", [], {}, { ok: true }, { ok: true, theme: { ...GOOD, mode: "x" } }, { ok: "true", theme: GOOD }, { error: 5 }]) {
    assert.deepEqual(plain(NS.themeReplyAction(r)), { action: "keep" }, JSON.stringify(r));
  }
});

test("sameTheme", () => {
  const a = NS.validateTheme(GOOD);
  assert.ok(NS.sameTheme(a, NS.validateTheme({ ...GOOD })));
  assert.ok(!NS.sameTheme(a, NS.validateTheme({ ...GOOD, bg: "#000000" })));
  assert.ok(NS.sameTheme(null, null));
  assert.ok(!NS.sameTheme(a, null));
});

const VP = { width: 1000, height: 800 };
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const base = () => ({ showIcon: true, suggestOnFocus: true, detected: true, dismissed: false, menuOpen: false, filling: false,
  typed: false, rect: rect(100, 100, 240, 36), viewport: VP });

test("shouldSuggest: shown for a detected, visible field", () => assert.equal(NS.shouldSuggest(base()), true));
test("shouldSuggest: each blocker hides it", () => {
  const cases = {
    showIcon: false, suggestOnFocus: false, detected: false, dismissed: true, menuOpen: true, filling: true, typed: true,
  };
  for (const [k, v] of Object.entries(cases)) assert.equal(NS.shouldSuggest({ ...base(), [k]: v }), false, k);
  assert.equal(NS.shouldSuggest({ ...base(), rect: rect(100, 100, 80, 36) }), false, "narrow");
  assert.equal(NS.shouldSuggest({ ...base(), rect: rect(100, 100, 240, 10) }), false, "tiny");
  assert.equal(NS.shouldSuggest({ ...base(), rect: rect(100, -100, 240, 36) }), false, "above viewport");
  assert.equal(NS.shouldSuggest({ ...base(), rect: rect(1200, 100, 240, 36) }), false, "right of viewport");
  assert.equal(NS.shouldSuggest({ ...base(), rect: null }), false);
  assert.equal(NS.shouldSuggest(null), false);
});

test("suggestPosition: below the field, left-aligned, width follows the field", () => {
  assert.deepEqual(plain(NS.suggestPosition(rect(100, 100, 240, 36), 40, VP)), { left: 100, top: 140, width: 240, placement: "below" });
  assert.equal(NS.suggestPosition(rect(100, 100, 150, 36), 40, VP).width, 200); // min width
  assert.equal(NS.suggestPosition(rect(100, 100, 600, 36), 40, VP).width, 320); // max width
});
test("suggestPosition: flips above near the bottom, clamps to the viewport", () => {
  const p = NS.suggestPosition(rect(100, 740, 240, 36), 40, VP);
  assert.equal(p.placement, "above");
  assert.equal(p.top, 740 - 4 - 40);
  assert.equal(NS.suggestPosition(rect(900, 100, 240, 36), 40, VP).left, 1000 - 240 - 8); // right edge
  assert.equal(NS.suggestPosition(rect(-50, 100, 240, 36), 40, VP).left, 8); // left edge
  const narrow = NS.suggestPosition(rect(0, 100, 240, 36), 40, { width: 180, height: 800 });
  assert.equal(narrow.width, 164);
  // No room above either: stays below.
  assert.equal(NS.suggestPosition(rect(100, 10, 240, 770), 40, VP).placement, "below");
});
test("suggestPosition: null when the field is off screen", () => {
  assert.equal(NS.suggestPosition(rect(100, 900, 240, 36), 40, VP), null);
  assert.equal(NS.suggestPosition(rect(-400, 100, 240, 36), 40, VP), null);
});
test("compact login: prefer below when clear, otherwise move above the field and its label", () => {
  const email = rect(100, 180, 260, 40);
  const label = rect(100, 156, 260, 18);
  const password = rect(100, 228, 260, 40);
  const adjacent = rect(370, 224, 120, 40);
  assert.equal(NS.suggestPosition(email, 45, VP, { avoid: [label, adjacent] }).top, 224);
  for (const height of [45, 78]) {
    const p = NS.suggestPosition(email, height, VP, { avoid: [password, label, adjacent] });
    assert.equal(p.placement, "above");
    assert.equal(p.top + height, label.top - 4);
  }
});
test("compact login: skip stacked controls near the top even in reverse DOM order", () => {
  const field = rect(20, 12, 220, 36);
  const avoid = [rect(20, 101, 220, 36), rect(20, 54, 220, 40)];
  const pos = NS.suggestPosition(field, 45, VP, { avoid });
  assert.equal(pos.top, 141);
  assert.equal(pos.placement, "below");
});
test("compact login: try both sides on short screens and never cover a control if no slot fits", () => {
  const field = rect(260, 50, 220, 36);
  const vp = { width: 760, height: 130 };
  const avoid = [];
  assert.equal(NS.suggestPosition(field, 45, vp, { avoid }).placement, "right");
  avoid.push(rect(485, 50, 200, 36));
  assert.equal(NS.suggestPosition(field, 45, vp, { avoid }).placement, "left");
  avoid.push(rect(30, 50, 220, 36));
  assert.equal(NS.suggestPosition(field, 45, vp, { avoid }), null);
});
test("rectsOverlap", () => {
  assert.ok(NS.rectsOverlap(rect(0, 0, 10, 10), rect(5, 5, 10, 10)));
  assert.ok(!NS.rectsOverlap(rect(0, 0, 10, 10), rect(10, 0, 10, 10)));
  assert.ok(!NS.rectsOverlap(null, rect(0, 0, 1, 1)));
});

// ---------- same site (Public Suffix List) ----------
test("sameSite: subdomains of the top host's registrable domain", () => {
  const yes = [
    ["login.example.com", "www.example.com"], ["example.com", "example.com"], ["example.com", "www.example.com"],
    ["a.b.example.co.uk", "www.example.co.uk"], ["Login.Example.COM", "www.example.com."], ["x.bbc.co.uk", "bbc.co.uk"],
    ["admin.myapp.github.io", "myapp.github.io"], ["myapp.github.io", "www.myapp.github.io"],
    ["api.shop.myshopify.com", "shop.myshopify.com"], ["a.b.s3.amazonaws.com", "c.b.s3.amazonaws.com"],
    ["city.kawasaki.jp", "www.city.kawasaki.jp"],
  ];
  for (const [h, t] of yes) assert.equal(NS.sameSite(h, t), true, `${h} ~ ${t}`);
});

test("sameSite: other sites, public suffixes, hosting tenants, IPs and localhost", () => {
  const no = [
    ["evil.com", "example.com"], ["example.com.evil.com", "example.com"], ["notexample.com", "example.com"],
    ["evil.co.uk", "example.co.uk"], ["other.co.uk", "co.uk"], ["co.uk", "example.co.uk"], ["example.com", "com"],
    // github.io-style private suffixes: every tenant is its own site
    ["evil.github.io", "myapp.github.io"], ["github.io", "myapp.github.io"], ["a.github.io", "github.io"],
    ["evil.herokuapp.com", "app.herokuapp.com"], ["evil.vercel.app", "app.vercel.app"], ["evil.blogspot.com", "me.blogspot.com"],
    ["evil.netlify.app", "app.netlify.app"], ["evil.pages.dev", "app.pages.dev"], ["evil.web.app", "app.web.app"],
    ["evil.firebaseapp.com", "app.firebaseapp.com"], ["evil.appspot.com", "app.appspot.com"],
    ["evil.azurewebsites.net", "app.azurewebsites.net"], ["d2.cloudfront.net", "d1.cloudfront.net"],
    ["evil.s3.amazonaws.com", "bucket.s3.amazonaws.com"],
    // wildcard rules: *.kawasaki.jp, so foo.kawasaki.jp is a suffix
    ["a.foo.kawasaki.jp", "b.foo.kawasaki.jp"],
    // IPs and localhost only match themselves
    ["127.0.0.1", "localhost"], ["10.0.0.2", "10.0.0.1"], ["1.example.com", "127.0.0.1"], ["::1", "[::2]"],
    ["app.localhost", "localhost"], ["a.app.localhost", "app.localhost"], ["localhost", "app.localhost"],
    ["", "example.com"], ["example.com", ""], [null, undefined],
  ];
  for (const [h, t] of no) assert.equal(NS.sameSite(h, t), false, `${h} !~ ${t}`);
  for (const h of ["127.0.0.1", "localhost", "[::1]", "app.localhost"]) assert.equal(NS.sameSite(h, h), true, h);
});

test("registrableDomain / publicSuffix follow the app's table", () => {
  const cases = [
    ["www.bbc.co.uk", "bbc.co.uk", "co.uk"], ["a.b.example.com", "example.com", "com"], ["myapp.github.io", "myapp.github.io", "github.io"],
    ["x.y.compute.amazonaws.com", "x.y.compute.amazonaws.com", "y.compute.amazonaws.com"],
    ["www.city.kobe.jp", "city.kobe.jp", "kobe.jp"], ["co.uk", null, "co.uk"], ["github.io", null, "github.io"],
    ["localhost", null, "localhost"], ["192.168.1.1", null, ""], ["[::1]", null, ""],
  ];
  for (const [h, reg, ps] of cases) {
    assert.equal(NS.registrableDomain(h), reg, `registrable ${h}`);
    assert.equal(NS.publicSuffix(h), ps, `suffix ${h}`);
  }
});

test("fillTargetOk: top frame must be the tab's origin; subframes same-site all the way up", () => {
  const TOP = "https://accounts.example.com";
  const sub = (origin, extra = {}) => ({ origin, top: false, ancestors: [TOP], fields: true, ...extra });
  assert.equal(NS.fillTargetOk({ origin: TOP, top: true, ancestors: [], fields: true }, 0, TOP), true);
  assert.equal(NS.fillTargetOk({ origin: TOP, top: true, fields: false }, 0, TOP), false, "no fields");
  assert.equal(NS.fillTargetOk({ origin: "https://evil.org", top: true, fields: true }, 0, TOP), false, "top navigated away");
  assert.equal(NS.fillTargetOk({ origin: TOP, top: false, fields: true }, 0, TOP), false);
  assert.equal(NS.fillTargetOk(sub("https://login.example.com"), 3, TOP), true);
  assert.equal(NS.fillTargetOk(sub("https://a.b.example.com", { ancestors: ["https://login.example.com", TOP] }), 4, TOP), true);
  assert.equal(NS.fillTargetOk(sub("https://evil.org"), 3, TOP), false);
  assert.equal(NS.fillTargetOk(sub("https://login.example.com", { ancestors: ["https://evil.org", TOP] }), 3, TOP), false);
  assert.equal(NS.fillTargetOk(sub("https://login.example.com", { ancestors: ["https://login.example.com"] }), 3, TOP), false);
  assert.equal(NS.fillTargetOk(sub("https://login.example.com", { ancestors: null }), 3, TOP), false, "no ancestorOrigins");
  assert.equal(NS.fillTargetOk(sub("https://login.example.com", { ancestors: [] }), 3, TOP), false);
  assert.equal(NS.fillTargetOk(sub("http://login.example.com"), 3, TOP), false, "insecure frame");
  assert.equal(NS.fillTargetOk(sub("https://login.example.com", { top: true }), 3, TOP), false);
  assert.equal(NS.fillTargetOk(sub("null"), 3, TOP), false, "opaque origin");
  assert.equal(NS.fillTargetOk(sub("https://login.example.com"), "3", TOP), false);
  assert.equal(NS.fillTargetOk(null, 0, TOP), false);
  const gh = "https://me.github.io";
  assert.equal(NS.fillTargetOk({ origin: "https://evil.github.io", top: false, ancestors: [gh], fields: true }, 2, gh), false);
  assert.equal(NS.fillTargetOk({ origin: "http://localhost:8000", top: true, fields: true }, 0, "http://localhost:8000"), true);
  assert.equal(NS.fillTargetOk({ origin: "http://127.0.0.1:8000", top: false, ancestors: ["http://localhost:8000"], fields: true }, 1, "http://localhost:8000"), false);
});

// ---------- app <-> extension handshake ----------
test("appStatus: running, locked, not running", () => {
  const ping = { ok: true, appVersion: "0.9.0", locked: false, protocol: NS.PROTOCOL, minProtocol: 1 };
  assert.equal(NS.appStatus(ping, "0.5.0").state, "on");
  assert.equal(NS.appStatus({ ...ping, locked: true }, "0.5.0").state, "locked");
  assert.equal(NS.appStatus({ ...ping, locked: true }, "0.5.0").text, "Notiq is locked");
  for (const r of [null, undefined, "x", [], { error: "app_not_running" }, { error: "no_host" }, { ok: false }]) {
    assert.equal(NS.appStatus(r, "0.5.0").state, "off", JSON.stringify(r));
  }
});

test("appStatus: an older app (ping {ok:true}, protocol 1) is compatible", () => {
  assert.ok(NS.MIN_APP_PROTOCOL <= 1);
  assert.equal(NS.appStatus({ ok: true }, "0.5.0").state, "on");
});

test("appStatus: the compatibility rule in both directions", () => {
  const base = { ok: true, appVersion: "9.0.0", locked: false };
  // The app needs a newer extension.
  const ext = NS.appStatus({ ...base, protocol: NS.PROTOCOL + 1, minProtocol: NS.PROTOCOL + 1 }, "0.5.0");
  assert.equal(ext.state, "update_ext");
  assert.equal(ext.text, "Update the extension");
  assert.match(ext.detail, /Notiq 9\.0\.0 needs a newer Notiq Autofill extension \(you have v0\.5\.0\)/);
  assert.equal(NS.appStatus({ error: "extension_outdated", appVersion: "9.0.0" }, "0.5.0").state, "update_ext");
  // A newer app that still accepts this protocol is fine.
  assert.equal(NS.appStatus({ ...base, protocol: NS.PROTOCOL + 5, minProtocol: NS.PROTOCOL }, "0.5.0").state, "on");
  // (An app below MIN_APP_PROTOCOL: see the next test.)
  assert.equal(NS.appStatus({ ...base, protocol: "2" }, "0.5.0").state, "on", "a malformed protocol counts as 1");
  // Garbage versions are not echoed into the UI.
  assert.equal(NS.appStatus({ ...base, appVersion: "<img src=x>" }, "<b>").detail, "");
});

test("appStatus: Update Notiq when the app is older than MIN_APP_PROTOCOL", () => {
  // Re-load shared.js with a higher MIN_APP_PROTOCOL to exercise the branch the shipped value (1) never hits.
  const patched = src.replace(/const MIN_APP_PROTOCOL = \d+;/, "const MIN_APP_PROTOCOL = 2;");
  assert.notEqual(patched, src);
  const c = vm.createContext({ URL });
  vm.runInContext(patched, c);
  const s = c.NotiqShared.appStatus({ ok: true, appVersion: "0.8.3" }, "0.5.0");
  assert.equal(s.state, "update_app");
  assert.equal(s.text, "Update Notiq");
  assert.match(s.detail, /needs Notiq 0\.9\.0 or newer; you have 0\.8\.3/);
  assert.equal(c.NotiqShared.appStatus({ ok: true, protocol: 2 }, "0.5.0").state, "on");
});

test("protocol constants agree with the app's autofill.rs", () => {
  const rs = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src-tauri", "src", "autofill.rs"), "utf8");
  const appProtocol = Number(/pub const PROTOCOL: u64 = (\d+);/.exec(rs)[1]);
  const appMin = Number(/pub const MIN_EXTENSION_PROTOCOL: u64 = (\d+);/.exec(rs)[1]);
  assert.ok(appProtocol >= NS.MIN_APP_PROTOCOL, "this app is new enough for this extension");
  assert.ok(NS.PROTOCOL >= appMin, "this extension is new enough for this app");
  assert.equal(NS.PROTOCOL, appProtocol, "bump both sides together");
  assert.ok(NS.APP_VERSION_FOR_PROTOCOL[NS.PROTOCOL], "the first app version for the current protocol is known");
});

test("otpField: 2FA code fields by autocomplete, name / id / placeholder and label (Cloudflare-style names too)", () => {
  const yes = [
    { autocomplete: "one-time-code" }, { name: "twofactor_token" }, { name: "two_factor_token" }, { id: "twoFactorCode" },
    { name: "totp" }, { name: "otp_code" }, { id: "mfaCode" }, { placeholder: "Authenticator code" }, { name: "authCode" },
    { name: "x", labels: ["Authenticator code"] }, { name: "x", labels: ["Enter the code from your authenticator app"] },
    { name: "x", labels: ["Two-factor authentication code"] }, { name: "x", labels: ["Verification code"] },
    { name: "x", labels: ["2FA code"] }, { name: "x", labels: ["One-time passcode"] }, { name: "x", labels: ["Authentication code"] },
  ];
  for (const f of yes) assert.equal(NS.otpField(f), true, JSON.stringify(f));
});

test("otpField: never a bare code, passcode, promo code, postcode or a plain email field", () => {
  const no = [
    { name: "code" }, { name: "passcode" }, { name: "promo_code" }, { name: "postcode" }, { id: "zipCode" },
    { name: "x", labels: ["Code"] }, { name: "x", labels: ["Passcode"] }, { name: "x", labels: ["Promo code"] },
    { name: "x", labels: ["Discount code"] }, { name: "x", labels: ["Postcode"] }, { name: "x", labels: ["ZIP / Postal code"] },
    { name: "x", labels: ["Security code"] }, // a card's CVC label: the label alone does not make a 2FA field
    { name: "x", labels: ["Email verification"] }, { name: "email", labels: ["Email"] }, { autocomplete: "username" },
    null, "x", {},
  ];
  for (const f of no) assert.equal(NS.otpField(f), false, JSON.stringify(f));
});
