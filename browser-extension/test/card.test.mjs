// Unit tests for the payment-card helpers in browser-extension/shared.js (field detection, reply
// validation, value formatting).
//   node --test browser-extension/test/
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "shared.js"), "utf8");
const ctx = vm.createContext({});
vm.runInContext(src, ctx);
const NS = ctx.NotiqShared;
const plain = (o) => JSON.parse(JSON.stringify(o));

const input = (o) => ({ tag: "INPUT", type: "text", ...o });
const kind = (o) => { const r = NS.cardFieldKind(o); return r ? `${r.kind}${r.tagged ? "" : "?"}` : null; };

test("cardFieldKind: autocomplete tokens win and are marked tagged", () => {
  assert.equal(kind(input({ autocomplete: "cc-number" })), "number");
  assert.equal(kind(input({ autocomplete: "section-pay billing cc-exp" })), "exp");
  assert.equal(kind(input({ autocomplete: "cc-exp-month" })), "month");
  assert.equal(kind({ tag: "SELECT", autocomplete: "cc-exp-year" }), "year");
  assert.equal(kind(input({ autocomplete: "cc-name", name: "username" })), "name");
  assert.equal(kind(input({ type: "password", autocomplete: "cc-csc" })), "csc");
  assert.equal(kind(input({ type: "tel", autocomplete: "CC-NUMBER" })), "number");
});

test("cardFieldKind: name / id / placeholder / label hints (untagged)", () => {
  assert.equal(kind(input({ name: "cardnumber" })), "number?");
  assert.equal(kind(input({ id: "cc_num" })), "number?");
  assert.equal(kind(input({ label: "Credit card number" })), "number?");
  assert.equal(kind(input({ name: "card-holder-name" })), "name?");
  assert.equal(kind(input({ label: "Name on card" })), "name?");
  assert.equal(kind(input({ placeholder: "MM / YY" })), "exp?");
  assert.equal(kind(input({ name: "expiry" })), "exp?");
  assert.equal(kind(input({ name: "exp_month" })), "month?");
  assert.equal(kind({ tag: "select", name: "expiration-year" }), "year?");
  assert.equal(kind({ tag: "select", id: "month" }), "month?");
  assert.equal(kind(input({ name: "cvc" })), "csc?");
  assert.equal(kind(input({ type: "password", label: "Security code (CVV)" })), "csc?");
});

test("cardFieldKind: ignores login, address, OTP and unrelated fields", () => {
  for (const f of [
    input({ name: "email" }), input({ name: "username" }), input({ type: "password", name: "password" }),
    input({ type: "password", name: "card_number" }), // a masked number would be odd: never treat a password field as one
    input({ autocomplete: "one-time-code", name: "security_code" }), input({ autocomplete: "username", name: "card" }),
    input({ name: "street" }), input({ type: "checkbox", name: "cardnumber" }), input({ type: "hidden", autocomplete: "cc-number" }),
    { tag: "TEXTAREA", name: "cardnumber" }, null, "x",
  ]) assert.equal(NS.cardFieldKind(f), null, JSON.stringify(f));
});

const REPLY = { ok: true, title: "Visa", name: "Ann Lee", number: "4242424242424242", exp_month: "08", exp_year: "2027", csc: "123" };

test("validCardReply accepts the app's reply and returns a fresh object", () => {
  assert.deepEqual(plain(NS.validCardReply(REPLY)),
    { title: "Visa", name: "Ann Lee", number: "4242424242424242", month: "08", year: "2027", csc: "123" });
  assert.deepEqual(plain(NS.validCardReply({ ...REPLY, exp_month: "", exp_year: "", csc: "", name: "", title: 5 })),
    { title: "", name: "", number: "4242424242424242", month: "", year: "", csc: "" });
  assert.equal(NS.validCardReply({ ...REPLY, title: "a\u0007b" }).title, "a b");
});

test("validCardReply rejects anything off", () => {
  const bad = [
    null, "x", [], { ...REPLY, ok: false }, { error: "denied" },
    { ...REPLY, number: "4242 4242 4242 4242" }, { ...REPLY, number: "4242" }, { ...REPLY, number: "1".repeat(20) },
    { ...REPLY, number: 4242424242424242 }, { ...REPLY, exp_month: "13" }, { ...REPLY, exp_month: "8" },
    { ...REPLY, exp_year: "27" }, { ...REPLY, exp_year: "1999" }, { ...REPLY, exp_year: "" }, { ...REPLY, exp_month: "" },
    { ...REPLY, csc: "12" }, { ...REPLY, csc: "12345" }, { ...REPLY, csc: "abc" }, { ...REPLY, name: "x".repeat(101) },
  ];
  for (const b of bad) assert.equal(NS.validCardReply(b), null, JSON.stringify(b));
  for (const k of ["number", "exp_month", "exp_year", "csc", "name"]) {
    const r = { ...REPLY };
    delete r[k];
    assert.equal(NS.validCardReply(r), null, k);
  }
});

const CARD = { title: "Visa", name: "Ann Lee", number: "4242424242424242", month: "08", year: "2027", csc: "123" };
const val = (k, f, card = CARD) => NS.cardFieldValue(k, card, { tag: "INPUT", maxLength: -1, placeholder: "", ...f });

test("cardFieldValue: number, name and CVC", () => {
  assert.equal(val("number", {}), "4242424242424242");
  assert.equal(val("number", { maxLength: 19 }), "4242424242424242");
  assert.equal(val("number", { maxLength: 12 }), null); // would be cut off: leave it alone
  assert.equal(val("name", {}), "Ann Lee");
  assert.equal(val("name", { maxLength: 3 }), "Ann");
  assert.equal(val("csc", { maxLength: 4 }), "123");
  assert.equal(val("csc", {}, { ...CARD, csc: "" }), null);
  assert.equal(val("name", {}, { ...CARD, name: "" }), null);
  assert.equal(val("number", { tag: "SELECT" }), null);
});

test("cardFieldValue: one MM/YY field follows its placeholder and length", () => {
  assert.equal(val("exp", {}), "08/27");
  assert.equal(val("exp", { placeholder: "MM / YY" }), "08 / 27");
  assert.equal(val("exp", { placeholder: "MM / YY", maxLength: 5 }), "08/27");
  assert.equal(val("exp", { placeholder: "MM/YYYY" }), "08/2027");
  assert.equal(val("exp", { placeholder: "MM-YY" }), "08-27");
  assert.equal(val("exp", { maxLength: 4 }), "0827");
  assert.equal(val("exp", { placeholder: "MM/YYYY", maxLength: 5 }), "08/27");
  assert.equal(val("exp", {}, { ...CARD, month: "", year: "" }), null);
});

test("cardFieldValue: separate month / year inputs", () => {
  assert.equal(val("month", {}), "08");
  assert.equal(val("year", {}), "2027");
  assert.equal(val("year", { maxLength: 2 }), "27");
  assert.equal(val("year", { placeholder: "YY" }), "27");
});

const opts = (...pairs) => pairs.map(([value, text]) => ({ value, text: text ?? value }));
test("cardFieldValue: month / year selects pick the matching option's value", () => {
  const sel = (options) => ({ tag: "SELECT", options });
  assert.equal(val("month", sel(opts(["", "Month"], ["1"], ["8"], ["12"]))), "8");
  assert.equal(val("month", sel(opts(["01"], ["08"]))), "08");
  assert.equal(val("month", sel(opts(["a", "01 - January"], ["h", "08 - August"]))), "h");
  assert.equal(val("month", sel(opts(["jan", "January"], ["aug", "August"]))), "aug");
  assert.equal(val("month", sel(opts(["x", "Jan"], ["y", "Aug"]))), "y");
  assert.equal(val("month", sel(opts(["1"], ["2"]))), null);
  assert.equal(val("year", sel(opts(["", "Year"], ["2026"], ["2027"]))), "2027");
  assert.equal(val("year", sel(opts(["26"], ["27"]))), "27");
  assert.equal(val("year", sel(opts(["a", "2026"], ["b", "2027"]))), "b");
  assert.equal(val("year", sel(opts(["2030"]))), null);
  assert.equal(val("exp", sel(opts(["08/27"]))), null); // combined selects are left alone
});

// ---------- camelCase ids, digit-mask placeholders, which fields count ----------
test("cardFieldKind: camelCase names and ids are split into words", () => {
  assert.equal(kind(input({ name: "cardCvc" })), "csc?");
  assert.equal(kind(input({ id: "txtCVV" })), "csc?");
  assert.equal(kind(input({ name: "creditCardNumber" })), "number?");
  assert.equal(kind(input({ id: "cardHolderName" })), "name?");
  assert.equal(kind(input({ name: "cardExpiryDate" })), "exp?");
  // "Expiry" label + an "MM / YY" placeholder is one expiry box, not the month.
  assert.equal(kind(input({ name: "cardExpiry", placeholder: "MM / YY", label: "Expiry" })), "exp?");
  assert.equal(kind(input({ name: "exp_month", placeholder: "MM" })), "month?");
  // Still not card fields after the split.
  for (const f of [input({ name: "promoCode" }), input({ name: "postCode" }), input({ id: "discountCode" }), input({ name: "giftCardMessage" })]) {
    assert.equal(NS.cardFieldKind(f), null, JSON.stringify(f));
  }
});

test("cardFieldKind: a digit-mask placeholder is a (mask) card number, never on password / select fields", () => {
  for (const ph of ["1234 1234 1234 1234", "0000-0000-0000-0000", "•••• •••• •••• ••••", "xxxx xxxx xxxx xxxx", "1234123412341234"]) {
    const r = NS.cardFieldKind(input({ placeholder: ph }));
    assert.deepEqual(plain(r), { kind: "number", tagged: false, mask: true }, ph);
  }
  for (const ph of ["123 456 7890", "1234", "12/34", "000 000", "Search"]) assert.equal(NS.cardFieldKind(input({ placeholder: ph })), null, ph);
  assert.equal(NS.cardFieldKind(input({ type: "password", placeholder: "1234 1234 1234 1234" })), null);
});

test("cardFieldsKept: a mask number counts only next to an expiry or CVC; hint fields need a number", () => {
  const r = (o) => NS.cardFieldKind(input(o));
  const mask = r({ placeholder: "1234 1234 1234 1234" });
  const exp = r({ placeholder: "MM / YY" });
  const cvc = r({ name: "cvc" });
  const name = r({ label: "Name on card" });
  const month = NS.cardFieldKind({ tag: "select", id: "month" }); // bare "Month": weak
  const tagged = r({ autocomplete: "cc-csc" });
  assert.deepEqual(plain(NS.cardFieldsKept([mask, exp, cvc, name])), [true, true, true, true]);
  assert.deepEqual(plain(NS.cardFieldsKept([mask, cvc])), [true, true]);
  assert.deepEqual(plain(NS.cardFieldsKept([mask])), [false], "a lone 16-digit mask is not enough");
  assert.deepEqual(plain(NS.cardFieldsKept([mask, name])), [false, false]);
  assert.deepEqual(plain(NS.cardFieldsKept([mask, month])), [false, false], "a bare Month select does not vouch");
  assert.deepEqual(plain(NS.cardFieldsKept([exp, cvc])), [false, false], "hint fields without a number");
  assert.deepEqual(plain(NS.cardFieldsKept([tagged, exp])), [true, false]);
  assert.deepEqual(plain(NS.cardFieldsKept([r({ name: "cardnumber" }), exp, month])), [true, true, true]);
  assert.deepEqual(plain(NS.cardFieldsKept(null)), []);
  // Groups (forms): a mask number is vouched for only by its own form's expiry / CVC.
  assert.deepEqual(plain(NS.cardFieldsKept([mask, exp, mask], ["co", "co", "other"])), [true, true, false]);
  const passportExpiry = r({ name: "expiry" });
  assert.deepEqual(plain(NS.cardFieldsKept([mask, passportExpiry], ["newsletter", "passport"])), [false, false],
    "a lone mask in one form never turns another form's expiry into a card field");
});

// ---------- background: card / address requests from frames, and the right-click menu ----------
const dir = join(dirname(fileURLToPath(import.meta.url)), "..");
const IDENTITY = readFileSync(join(dir, "identity.js"), "utf8");
const BACKGROUND = readFileSync(join(dir, "background.js"), "utf8");
const EXT_ID = "notiq-test-id";
function event() {
  const fns = [];
  return { addListener: (fn) => fns.push(fn), fire: (...a) => fns.map((fn) => fn(...a)) };
}
function area() {
  const data = {};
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
const IDENTITY_REPLY = { ok: true, title: "Home", name: "Ann Lee", email: "", phone: "", address1: "1 Main St", address2: "",
  city: "Pune", state: "", postal: "411001", country: "India" };
function boot(url = "https://shop.example.com/checkout") {
  const native = [], tabMsgs = [], menus = [];
  const onMessage = event(), menuClicked = event();
  const tab = { id: 7, url, active: true };
  const chrome = {
    runtime: {
      id: EXT_ID, lastError: undefined, onMessage, getManifest: () => ({ version: "0.0.0-test" }),
      getURL: (p) => `chrome-extension://${EXT_ID}/${p}`,
      sendNativeMessage: (_h, msg, cb) => {
        native.push(plain(msg));
        const reply = msg.op === "fill_card" ? REPLY : msg.op === "fill_identity" ? IDENTITY_REPLY : { error: "x" };
        queueMicrotask(() => cb(plain(reply)));
      },
    },
    storage: { session: area(), local: area(), onChanged: event() },
    tabs: {
      onRemoved: event(), onUpdated: event(), query: async () => [tab],
      sendMessage: (...a) => { tabMsgs.push(plain(a.slice(0, 3).filter((x) => typeof x !== "function"))); return Promise.resolve(); },
    },
    commands: { onCommand: event() },
    contextMenus: {
      create: (p, cb) => { menus.push(plain(p)); if (cb) cb(); }, remove: (_id, cb) => cb && cb(), removeAll: (cb) => cb && cb(),
      onClicked: menuClicked,
    },
    scripting: { executeScript: async () => [] },
    action: { openPopup: async () => {} },
  };
  const ctx = vm.createContext({ chrome, setTimeout: () => 0, queueMicrotask, URL, console });
  vm.runInContext(src, ctx);
  vm.runInContext(IDENTITY, ctx);
  vm.runInContext(BACKGROUND, ctx);
  const fire = (msg, sender) => new Promise((resolve) => {
    const r = onMessage.fire(msg, sender, (x) => resolve(plain(x)));
    if (!r.includes(true)) resolve(undefined);
  });
  return {
    native, tabMsgs, menus, menuClicked, tab,
    vault: () => native.filter((m) => m.op !== "theme" && m.op !== "ping" && m.op !== "identities"),
    page: (type, extra = {}, { frameUrl = tab.url, frameId = 0 } = {}) => fire({ type, ...extra }, { id: EXT_ID, url: frameUrl, frameId, tab }),
  };
}
const settle = () => new Promise((r) => setTimeout(r, 5));

test("fillCard / fillIdentity: same-site subframes may ask; cross-site payment frames (Stripe etc.) are refused", async () => {
  const sw = boot();
  const same = { frameUrl: "https://pay.example.com/card", frameId: 3 };
  assert.equal((await sw.page("fillCard", {}, same)).ok, true);
  assert.equal((await sw.page("fillIdentity", {}, same)).ok, true);
  assert.deepEqual(sw.vault().map((m) => [m.op, m.host]), [["fill_card", "shop.example.com"], ["fill_identity", "shop.example.com"]],
    "the host is always the top page's");
  for (const frameUrl of ["https://js.stripe.com/v3/elements-inner-card", "https://checkoutshopper-live.adyen.com/x",
    "https://assets.braintreegateway.com/hosted", "https://example.com.evil.org/f", "http://pay.example.com/card"]) {
    for (const type of ["fillCard", "fillIdentity", "identities"]) {
      assert.equal(await sw.page(type, {}, { frameUrl, frameId: 4 }), undefined, `${type} from ${frameUrl}`);
    }
  }
  assert.equal(sw.vault().length, 2, "nothing more reached Notiq");
});

test("fillCard / fillIdentity: insecure top pages get nothing", async () => {
  const sw = boot("http://shop.example.com/checkout");
  assert.deepEqual(await sw.page("fillCard"), { error: "not_https" });
  assert.deepEqual(await sw.page("fillIdentity"), { error: "not_https" });
  assert.equal(sw.vault().length, 0);
});

test("right-click menu: 'Fill card' and 'Fill address / identity' items exist, on editable fields only", async () => {
  const sw = boot();
  await settle();
  const titles = Object.fromEntries(sw.menus.filter((m) => m.title).map((m) => [m.id, m.title]));
  assert.equal(titles["nq-card"], "Fill card");
  assert.equal(titles["nq-identity"], "Fill address / identity");
  assert.ok(sw.menus.every((m) => Array.isArray(m.contexts) && m.contexts.length === 1 && m.contexts[0] === "editable"));
});

test("right-click 'Fill card': only to the clicked frame, only same-site https frames, never asks Notiq itself", async () => {
  const sw = boot();
  await settle();
  const pageUrl = sw.tab.url;
  sw.menuClicked.fire({ menuItemId: "nq-card", frameId: 0, pageUrl }, sw.tab);
  sw.menuClicked.fire({ menuItemId: "nq-card", frameId: 2, frameUrl: "https://pay.example.com/f", pageUrl }, sw.tab);
  sw.menuClicked.fire({ menuItemId: "nq-card", frameId: 5, frameUrl: "https://js.stripe.com/v3/x", pageUrl }, sw.tab);
  sw.menuClicked.fire({ menuItemId: "nq-card", frameId: 6, frameUrl: "http://pay.example.com/f", pageUrl }, sw.tab);
  await settle();
  assert.deepEqual(sw.tabMsgs, [
    [7, { type: "menuFill", action: "card" }, { frameId: 0 }],
    [7, { type: "menuFill", action: "card" }, { frameId: 2 }],
  ]);
  const insecure = boot("http://shop.example.com/");
  await settle();
  insecure.menuClicked.fire({ menuItemId: "nq-card", frameId: 0, pageUrl: insecure.tab.url }, insecure.tab);
  await settle();
  assert.deepEqual(insecure.tabMsgs, []);
  assert.equal(sw.vault().length + insecure.vault().length, 0, "the menu itself never reaches Notiq");
});
