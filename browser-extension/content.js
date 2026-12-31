// Notiq Autofill — content script (top frame, plus same-site frames).
//
// 1. Detects login fields and puts a small Notiq icon inside them. Clicking the
//    icon (a real, trusted user click only) asks the background to fill; the
//    Notiq app still asks the user to Allow. Nothing is requested on page load,
//    so the icon never reveals whether the vault has a login for this site.
//    On sign-up / change-password fields the icon opens a small menu that can
//    generate a strong password locally (it is only sent anywhere through the
//    normal save offer after the form is submitted).
// 2. Notices a submitted login and, once the page no longer shows a password
//    field, offers "Save login to Notiq?" (or "Update password in Notiq?" for a
//    change-password form). Saving again needs approval in Notiq.
//
// Frames: the script runs in every frame, but quits at once unless the frame
// and all its ancestors are on the same site as the top page (anti-phishing).
// The background re-checks this from the tab's real URL before any fill.
//
// Everything visible lives in ONE closed shadow root per frame, so page CSS/JS
// cannot read or restyle it. No secret is ever written to the page DOM, a
// page-visible object, window.postMessage or the console.
//
// Private (incognito) windows: nothing at all runs (no icons, menus, fills, save offers) unless Notiq allows
// autofill there (Settings → Vault → Browser autofill; cached by the background in `incognitoAllowed`). When it
// is turned on later, the script starts then.
(() => {
  "use strict";
  const NSP = globalThis.NotiqShared;
  if (NSP && NSP.inPrivateContext()) NSP.whenPrivateAllowed(main);
  else main();

  function main() {
  const NS = globalThis.NotiqShared; // shared.js, loaded just before this file
  const FK = globalThis.NotiqFill;   // fillkit.js, likewise
  if (!NS || !FK || !globalThis.NotiqGen) return; // generator.js too

  const isLocalHost = (h) => h === "localhost" || h === "127.0.0.1";
  const pageHost = () => String(location.hostname || "").toLowerCase();
  const secureUrl = (protocol, host) => protocol === "https:" || (protocol === "http:" && isLocalHost(host));
  const pageSecure = () => secureUrl(location.protocol, pageHost());
  if (!pageSecure()) return;

  // "Same site" = the top host's registrable domain per the Public Suffix List (shared.js).
  // IPs and localhost only match themselves; github.io-style tenants never match each other.
  const sameSite = NS.sameSite;

  const IS_TOP = window.top === window;
  let TOP_HOST = pageHost();
  if (!IS_TOP) {
    let ao = null;
    try { ao = location.ancestorOrigins; } catch { ao = null; }
    if (!ao || !ao.length) return;
    const hosts = [];
    for (let i = 0; i < ao.length; i++) {
      let u;
      try { u = new URL(ao[i]); } catch { return; } // opaque ("null") origins: sandboxed frames
      const h = u.hostname.toLowerCase();
      if (!h || !secureUrl(u.protocol, h)) return;
      hosts.push(h);
    }
    TOP_HOST = hosts[hosts.length - 1];
    if (!hosts.every((h) => sameSite(h, TOP_HOST)) || !sameSite(pageHost(), TOP_HOST)) return; // cross-site frame: do nothing at all
  }
  const topHost = () => (IS_TOP ? pageHost() : TOP_HOST);

  // Same wording as popup.js, plus the save-specific errors.
  const TEXT = {
    app_not_running: "Notiq isn't running. Open the app and try again.",
    no_host: "Notiq isn't set up for this browser yet. Start the Notiq app once, then restart the browser.",
    locked: "The vault is locked. Unlock it in Notiq, then try again.",
    denied: "You declined in Notiq.",
    no_match: "No saved login for this site in your vault.",
    timeout: "No answer from Notiq in time.",
    not_https: "Autofill only works on secure (https) pages.",
    no_fields: "Couldn't find a login form on this page.",
    no_username: "This login has no username saved. Add it in Notiq.",
    bad_request: "Notiq couldn't read this login.",
    expired: "This save offer expired.",
    busy: "Notiq is already waiting for your approval.",
    no_reply: "Notiq didn't answer. Reload the page and try again.",
    stale: "That list of logins expired. Try again.",
    no_card: "No saved card in your vault.",
    no_card_fields: "Couldn't find card fields on this page.",
    no_code: "No 2FA code saved for this site in your vault.",
    bad_code: "The code doesn't fit these boxes.",
  };
  const GENERIC = "Something went wrong.";
  const SAVE_TEXT = { saved: "Saved to Notiq", updated: "Password updated in Notiq", unchanged: "Already saved" };
  const RETRYABLE = new Set(["locked", "timeout", "app_not_running", "no_host", "no_reply", "busy"]);

  const ICON_MIN = 14, ICON_MAX = 28, MIN_W = 120, MIN_H = 16;
  const MAX_PW = 1024, MAX_USER = 512;
  const USER_TTL = 5 * 60 * 1000, BAR_IDLE = 25 * 1000, DEDUPE_MS = 3000;
  const LOGIN_PATH = /login|signin|sign-in|sso|auth/i;
  const USER_HINT = /user|email|login|account/i;
  const SUBMIT_TEXT = /log ?in|sign ?in|sign ?up|continue|next|submit|register|create|save|change|update|enter|weiter|anmelden/i;
  const CURRENT_HINT = /current|old|existing/i;
  const NEW_HINT = /new.?pass|confirm|repeat|retype|re-?enter|verify|pass(word)?.?2/i;
  const MAX_CHOICES = 20;

  const settings = { offerSave: true, showIcon: true, suggestOnFocus: false, neverSave: [], hiddenSites: [], reuseTrusted: [] };
  // The in-field UI (icons, focus suggestion) is on: the setting, and this site isn't in "Hide Notiq on this site".
  // The toolbar button, Alt+Shift+L and the right-click menu keep working on a hidden site.
  const siteHidden = () => settings.hiddenSites.includes(topHost());
  const iconsOn = () => settings.showIcon && !siteHidden();
  let cachedTheme = null; // validated theme from the Notiq app (chrome.storage.local `theme`), or null
  let filled = null;   // { username, password } that Notiq just put on this page (memory only)
  let lastUser = null; // { host, value, at } last username typed here (multi-step flows)
  let lastSent = null; // { username, password, at } dedupe of capture messages

  // ---------- messaging ----------
  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) resolve({ error: "no_reply" });
          else resolve(res && typeof res === "object" ? res : { error: "no_reply" });
        });
      } catch {
        resolve({ error: "no_reply" }); // extension was reloaded; this script is orphaned
      }
    });
  }
  const errText = (code) => (typeof code === "string" && Object.prototype.hasOwnProperty.call(TEXT, code) ? TEXT[code] : GENERIC);

  // ---------- field helpers ----------
  const attr = (el, n) => String((el.getAttribute && el.getAttribute(n)) || "");
  const typeOf = (el) => String(el.type || "text").toLowerCase();
  const isInput = (el) => !!el && el.tagName === "INPUT";
  const isPassword = (el) => isInput(el) && typeOf(el) === "password";
  const isTextual = (el) => isInput(el) && ["text", "email", "tel"].includes(typeOf(el));
  const hintOf = (el) => `${el.name || ""} ${el.id || ""} ${attr(el, "placeholder")}`;
  const acOf = (el) => attr(el, "autocomplete").toLowerCase().split(/\s+/);
  // A one-time (2FA) code field: autocomplete, name / id / placeholder, or its label / aria-label(ledby)
  // (NotiqShared.otpField: "twofactor_token", "Authenticator code"; never a bare "code" or "passcode").
  const isOtp = (el) => NS.otpField({
    autocomplete: attr(el, "autocomplete"), name: el.name, id: el.id, placeholder: attr(el, "placeholder"),
    labels: FK.describeField(el),
  });
  function isUserLike(el) {
    if (!isTextual(el) || isOtp(el)) return false;
    const ac = acOf(el);
    return ac.includes("username") || ac.includes("email") || typeOf(el) === "email" || USER_HINT.test(hintOf(el));
  }
  // The items of a tree-ordered list (inputsIn) that come before `ref`. Unlike
  // compareDocumentPosition this also orders fields in different shadow trees.
  const beforeIn = (list, ref) => { const k = list.indexOf(ref); return k < 0 ? [] : list.slice(0, k); };

  // ---------- open shadow roots ----------
  // Web-component login forms keep their inputs in OPEN shadow roots, which
  // querySelectorAll doesn't enter. Each scan lists the open roots under the
  // document (NotiqFill.shadowRoots: bounded depth and count; our own closed
  // overlay is never entered); while there are none, lookups stay plain
  // querySelectorAll. New roots are watched for mutations, and their submit and
  // scroll events (which don't leave a shadow root) are listened to as well.
  let shadowList = [];
  const hookedRoots = new WeakSet();
  const skipOwn = (h) => h === shadowHost;
  function refreshShadows() {
    shadowList = FK.shadowRoots(document, { skip: skipOwn });
    for (const sr of shadowList) {
      if (hookedRoots.has(sr)) continue;
      hookedRoots.add(sr);
      try { mo.observe(sr, MO_OPTS); } catch { /* not observable */ }
      sr.addEventListener("submit", onSubmit, true);
      sr.addEventListener("scroll", schedulePosition, { capture: true, passive: true });
    }
  }
  const deepAll = (scope, sel) => (shadowList.length
    ? FK.deepQuery(scope || document, sel, { skip: skipOwn })
    : Array.from((scope || document).querySelectorAll(sel)));
  const inputsIn = (scope) => deepAll(scope, "input");
  const activeField = () => FK.deepActive(document);

  // getComputedStyle results, kept only while one scan runs (null otherwise).
  let styleCache = null;
  function styleOf(n) {
    if (!styleCache) return getComputedStyle(n);
    let cs = styleCache.get(n);
    if (!cs) {
      const c = getComputedStyle(n);
      cs = { display: c.display, opacity: c.opacity, visibility: c.visibility };
      styleCache.set(n, cs);
    }
    return cs;
  }
  function shown(el, minW = 1, minH = 1) {
    if (!el || !el.isConnected || el.disabled) return false;
    const r = el.getBoundingClientRect();
    if (r.width < minW || r.height < minH) return false;
    let n = el;
    for (let depth = 0; n && n.nodeType === 1 && depth < 12; depth++, n = FK.parentAcross(n)) {
      const cs = styleOf(n);
      if (cs.display === "none" || parseFloat(cs.opacity) === 0) return false;
      if (depth === 0 && (cs.visibility === "hidden" || cs.visibility === "collapse")) return false;
    }
    return !(el.closest && el.closest('[aria-hidden="true"]'));
  }
  const usable = (el) => shown(el, MIN_W, MIN_H) && !el.readOnly;

  // The form, or for formless (SPA) password fields the closest ancestor that also holds another input.
  // The climb steps out of shadow roots, so a password inside its own web component finds the
  // username component next to it.
  function scopeOf(field) {
    if (field.form) return field.form;
    let n = FK.parentAcross(field);
    for (let i = 0; n && i < 6; i++, n = FK.parentAcross(n)) {
      if (inputsIn(n).some((x) => x !== field && isTextual(x))) return n;
    }
    return field.parentElement || field.getRootNode() || document; // a shadow root at the top of its tree
  }

  // Sign-up / change-password detection.
  const isCurrentPw = (i) => isPassword(i) && (acOf(i).includes("current-password") || CURRENT_HINT.test(hintOf(i)));
  // The part of the page that makes up `field`'s form: the <form>, else the closest
  // ancestor that has a button (not the whole body).
  function areaOf(field) {
    if (field.form) return field.form;
    let n = FK.parentAcross(field);
    for (let i = 0; n && n.nodeType === 1 && i < 8; i++, n = FK.parentAcross(n)) {
      if (n === document.body || n === document.documentElement) break;
      if (deepAll(n, 'button, input[type="submit"]').some((b) => shown(b))) return n;
    }
    return scopeOf(field);
  }
  const textsOf = (nodes, max = 20) => Array.from(nodes).slice(0, max)
    .map((n) => String(n.value && n.tagName === "INPUT" ? n.value : n.textContent || attr(n, "aria-label")).replace(/\s+/g, " ").trim().slice(0, 160));
  const labelTextOf = (i) => [attr(i, "aria-label"), ...textsOf(i.labels || [], 3)];
  const NAME_FIELD = /(first|last|full|given|family).?name|^name$/i;
  // What the form around `field` says about itself (see NotiqFill.signupScore).
  function formSignals(field, newPasswords) {
    const area = areaOf(field);
    const all = (sel) => deepAll(area, sel);
    // Submit buttons only: a "Create account" side button on a sign-in form is not its action.
    const buttons = all('button, input[type="submit"]').filter((b) => shown(b) && (!field.form || b.type === "submit"));
    let headings = textsOf(all("h1, h2, h3, legend"), 4);
    if (!headings.length) headings = [...textsOf(document.querySelectorAll("h1"), 1), document.title];
    const near = area.parentElement && area.parentElement !== document.documentElement && area.parentElement !== document.body ? area.parentElement : area;
    const inputs = inputsIn(area);
    return {
      autocomplete: acOf(field),
      hint: [hintOf(field), ...labelTextOf(field)],
      newPasswords,
      buttons: textsOf(buttons, 6),
      formName: area.nodeType === 1 ? `${attr(area, "id")} ${attr(area, "name")} ${attr(area, "class")} ${attr(area, "action").split("?")[0]}` : "",
      path: location.pathname,
      headings,
      links: textsOf(deepAll(near, 'a, button, [role="button"]'), 30),
      checks: inputs.filter((i) => typeOf(i) === "checkbox").flatMap((i) => labelTextOf(i)),
      nameField: inputs.some((i) => isTextual(i) && shown(i) &&
        (acOf(i).some((t) => ["name", "given-name", "family-name"].includes(t)) || NAME_FIELD.test(i.name || i.id || ""))),
      confirmEmail: inputs.some((i) => isTextual(i) && /(confirm|repeat|retype|verify).{0,8}e?-?mail/i.test(hintOf(i))),
    };
  }

  // For a "new password" field: the fields a generated password goes into (the
  // new one and any confirm field in the same form) and the current-password
  // field if the form has one. null for ordinary login password fields.
  function newPasswordInfo(field) {
    if (!isPassword(field) || isCurrentPw(field)) return null;
    const pws = inputsIn(scopeOf(field)).filter((i) => isPassword(i) && usable(i));
    let current = pws.find(isCurrentPw) || null;
    // Old + new + confirm with nothing marking the old one: it is the first.
    if (!current && pws.length >= 3) current = pws[0];
    if (field === current) return null;
    const others = pws.filter((i) => i !== current);
    // With a current-password field beside it, a second field that is marked new is a change form.
    const marked = acOf(field).includes("new-password") || NEW_HINT.test(hintOf(field));
    if (!(current && (marked || others.length >= 2)) && !FK.isSignup(formSignals(field, others.length))) return null;
    const targets = others.slice();
    if (!targets.includes(field)) targets.unshift(field);
    return { targets, current };
  }
  // A username / email field that belongs to a sign-up step with no password yet.
  const signupStep = (field) => FK.isSignup({ ...formSignals(field, 0), autocomplete: [] });

  // Split one-time-code boxes: 4–8 consecutive single-character inputs, at
  // least one of which says it takes a code / digits.
  function otpBoxes() {
    const isBox = (i) => ["text", "tel", "number"].includes(typeOf(i)) && i.maxLength === 1 && shown(i) && !i.readOnly;
    const runs = [];
    let run = [];
    for (const i of inputsIn(document)) {
      if (typeOf(i) === "hidden") continue;
      if (isBox(i)) { run.push(i); continue; }
      if (run.length) runs.push(run);
      run = [];
    }
    if (run.length) runs.push(run);
    const codeLike = (i) => acOf(i).includes("one-time-code") || attr(i, "inputmode").toLowerCase() === "numeric" ||
      typeOf(i) === "number" || isOtp(i);
    return runs.find((r) => r.length >= 4 && r.length <= 8 && r.some(codeLike)) || null;
  }

  // Code-only pages (the 2FA step after the password page): a one-time-code field, or a
  // run of split code boxes, on a page that shows no password field (a login page with a
  // code field gets the code with the normal fill). Its icon asks Notiq for the matching
  // login's code only ({type:"fill", intent:"code"}), with the usual approval.
  const CODE_MIN_W = 80;
  let codeFields = new Map(); // icon field -> its split boxes (array) or null for a single field; refreshed by scan()
  const isCodeInput = (i) => (isTextual(i) || typeOf(i) === "number") && isOtp(i) && i.maxLength !== 1;
  function detectCodeFields() {
    const out = new Map();
    if (anyVisiblePassword()) return out;
    const boxes = otpBoxes();
    if (boxes) out.set(boxes[0], boxes);
    for (const i of inputsIn(document)) {
      if (out.size >= 4) break;
      if (!isCodeInput(i) || cardFields.has(i) || i.readOnly || !shown(i, CODE_MIN_W, MIN_H)) continue;
      out.set(i, null);
    }
    return out;
  }

  // ---------- detection ----------
  function detect() {
    const out = new Set();
    for (const pw of inputsIn(document)) {
      if (!isPassword(pw) || !usable(pw) || cardKindOf(pw)) continue; // a masked CVC field is not a login
      out.add(pw);
      // Creating or changing a password: a saved login doesn't belong in the other fields.
      if (newPasswordInfo(pw)) continue;
      for (const i of inputsIn(scopeOf(pw))) if (i !== pw && isUserLike(i) && usable(i)) out.add(i);
    }
    // Username-first flows: the only text field of a form on a login-looking URL.
    if (LOGIN_PATH.test(location.pathname)) {
      for (const form of shadowList.length ? deepAll(document, "form") : Array.from(document.forms || [])) {
        const ins = inputsIn(form);
        if (ins.some((i) => isPassword(i) && shown(i))) continue;
        const texts = ins.filter((i) => isTextual(i) && shown(i));
        if (texts.length === 1 && isUserLike(texts[0]) && usable(texts[0]) && !signupStep(texts[0])) out.add(texts[0]);
      }
      // The same step built without a <form> (Google): only a field that declares itself the
      // username, and only when it is the single one and no password field is showing.
      if (!anyVisiblePassword()) {
        const named = inputsIn(document).filter((i) => !i.form && isTextual(i) && !isOtp(i) && acOf(i).includes("username") && shown(i));
        if (named.length === 1 && usable(named[0]) && !signupStep(named[0])) out.add(named[0]);
      }
    }
    return out;
  }
  const anyVisiblePassword = () => inputsIn(document).some((i) => isPassword(i) && shown(i));

  // ---------- overlay (one closed shadow root) ----------
  // Colours come only from the --nq-* custom properties that NotiqShared.applyTheme
  // sets (one validated #rrggbb value at a time) on .nq-root; tints are color-mix().
  const CSS = `
:host { all: initial; }
.nq-root { --nq-font: system-ui, -apple-system, "Segoe UI", sans-serif;
  --nq-hover: color-mix(in srgb, var(--nq-primary) 10%, transparent);
  --nq-line: color-mix(in srgb, var(--nq-primary) 12%, var(--nq-border));
  --nq-ring: color-mix(in srgb, var(--nq-primary) 60%, transparent);
  --nq-shadow: 0 10px 28px #0004, 0 2px 6px #0002;
  --nq-primary-hover: color-mix(in srgb, var(--nq-primary) 86%, var(--nq-text));
  /* text inks: the theme colour pulled towards the text colour so small text stays >= 4.5:1 (also on custom themes) */
  --nq-muted-ink: color-mix(in srgb, var(--nq-muted) 80%, var(--nq-text));
  --nq-ok-ink: color-mix(in srgb, var(--nq-success) 65%, var(--nq-text));
  --nq-err-ink: color-mix(in srgb, var(--nq-danger) 80%, var(--nq-text));
  --nq-accent-ink: color-mix(in srgb, var(--nq-primary) 80%, var(--nq-text));
  color: var(--nq-text); font: 13px/1.4 var(--nq-font); }
.nq-root[data-nq-mode="light"] { --nq-shadow: 0 10px 28px color-mix(in srgb, #0f172a 16%, transparent), 0 1px 3px color-mix(in srgb, #0f172a 14%, transparent); }
.nq-wrap { position: fixed; pointer-events: none; }
.nq-icon { all: initial; box-sizing: border-box; position: absolute; inset: 0; width: 100%; height: 100%;
  display: flex; align-items: center; justify-content: center; border-radius: 30%; cursor: pointer; pointer-events: auto;
  background: linear-gradient(145deg, color-mix(in srgb, var(--nq-primary) 88%, #fff), var(--nq-primary) 55%, color-mix(in srgb, var(--nq-primary) 84%, #000));
  color: var(--nq-on-primary); opacity: .86;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, #fff 18%, transparent), 0 1px 2px color-mix(in srgb, #000 28%, transparent);
  transition: opacity .15s, transform .15s, box-shadow .15s; animation: nq-pop .18s ease-out; }
.active .nq-icon, .waiting .nq-icon, .done .nq-icon, .error .nq-icon { opacity: 1; }
.active .nq-icon { box-shadow: inset 0 0 0 1px color-mix(in srgb, #fff 18%, transparent), 0 0 0 3px color-mix(in srgb, var(--nq-primary) 24%, transparent), 0 1px 3px color-mix(in srgb, #000 28%, transparent); }
.nq-icon:hover { opacity: 1; transform: scale(1.08); }
.nq-icon:active { transform: scale(.94); }
.nq-icon:focus-visible { outline: 2px solid var(--nq-primary); outline-offset: 2px; }
.nq-icon svg { width: 68%; height: 68%; display: block; }
.nq-spin { display: none; width: 9px; height: 9px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--nq-primary) 30%, transparent);
  border-top-color: var(--nq-primary); animation: nq-rot .8s linear infinite; }
.nq-icon .nq-spin { box-sizing: border-box; width: 58%; height: 58%;
  border-color: color-mix(in srgb, var(--nq-on-primary) 35%, transparent); border-top-color: var(--nq-on-primary); }
.nq-ok, .nq-err { display: none !important; }
.waiting .nq-mark, .done .nq-mark, .error .nq-mark { display: none; }
.waiting .nq-spin { display: block; }
.done .nq-ok, .error .nq-err { display: block !important; }
.done .nq-icon { background: var(--nq-success); color: var(--nq-bg); }
.error .nq-icon { background: var(--nq-danger); color: var(--nq-bg); }
.nq-tip { display: none; position: absolute; top: calc(100% + 6px); right: 0; width: max-content; max-width: 240px;
  padding: 6px 9px; border-radius: 7px; background: var(--nq-bg); color: var(--nq-text); border: 1px solid var(--nq-line);
  font: 500 12px/1.35 var(--nq-font); box-shadow: var(--nq-shadow); }
.has-tip .nq-tip { display: block; }
.nq-bar { box-sizing: border-box; position: fixed; top: 16px; right: 16px; width: 360px; max-width: calc(100vw - 32px);
  pointer-events: auto; background: var(--nq-bg); color: var(--nq-text); border: 1px solid var(--nq-line);
  border-radius: 12px; padding: 14px 14px 12px;
  box-shadow: var(--nq-shadow); font: 13px/1.4 var(--nq-font);
  animation: nq-in .22s ease-out; }
.nq-bar.out { opacity: 0; transform: translateY(-6px); transition: opacity .18s, transform .18s; }
.nq-head { display: flex; gap: 10px; align-items: center; min-width: 0; }
.nq-logo { flex: none; width: 30px; height: 30px; border-radius: 8px; background: color-mix(in srgb, var(--nq-primary) 14%, transparent); color: var(--nq-primary);
  display: flex; align-items: center; justify-content: center; }
.nq-logo svg { width: 16px; height: 16px; }
.nq-text { min-width: 0; }
.nq-title { font-weight: 650; font-size: 14px; }
.nq-sub { font-size: 13px; color: var(--nq-muted-ink); unicode-bidi: plaintext; overflow-wrap: anywhere; }
.nq-status { display: none; margin-top: 10px; font-size: 12.5px; align-items: center; gap: 8px; }
.nq-status.show { display: flex; }
.nq-status.err { color: var(--nq-err-ink); }
.nq-status.ok { color: var(--nq-ok-ink); }
.nq-status .nq-spin { display: block; flex: none; }
.nq-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; align-items: center; }
.nq-btn { all: initial; box-sizing: border-box; font: 600 12.5px/1 var(--nq-font);
  padding: 8px 12px; border-radius: 8px; cursor: pointer; color: var(--nq-text); border: 1px solid color-mix(in srgb, var(--nq-text) 20%, transparent); }
.nq-btn:hover { border-color: color-mix(in srgb, var(--nq-text) 45%, transparent); }
.nq-btn:focus-visible { outline: 2px solid var(--nq-primary); outline-offset: 2px; }
.nq-primary { background: var(--nq-primary); color: var(--nq-on-primary); border-color: var(--nq-primary); }
.nq-primary:hover { background: var(--nq-primary-hover); border-color: var(--nq-primary-hover); }
.nq-quiet { margin-left: auto; border-color: transparent; color: var(--nq-muted-ink); font-weight: 500; }
.nq-quiet:hover { color: var(--nq-text); border-color: transparent; text-decoration: underline; }
.nq-menu { box-sizing: border-box; position: fixed; width: 316px; max-width: calc(100vw - 16px); max-height: min(380px, calc(100vh - 16px)); overscroll-behavior: contain; scrollbar-width: thin;
  overflow-y: auto; pointer-events: auto; background: var(--nq-bg); color: var(--nq-text); border: 1px solid var(--nq-line);
  border-radius: 14px; padding: 6px; box-shadow: var(--nq-shadow);
  font: 13px/1.35 var(--nq-font); animation: nq-in .16s ease-out; }
.nq-menu:not(.nq-card) .nq-chead { padding: 8px 7px 12px; border-bottom: 1px solid var(--nq-border); margin-bottom: 5px; }
.nq-menu .nq-ctext .nq-isub { white-space: normal; overflow-wrap: anywhere; direction: ltr; unicode-bidi: isolate; }
.nq-menu:not(.nq-card) > .nq-item { padding: 10px 27px 10px 10px; position: relative; }
.nq-menu:not(.nq-card) > .nq-item::after { content: ""; position: absolute; top: calc(50% - 4px); right: 12px;
  width: 6px; height: 6px; transform: rotate(45deg); border: solid var(--nq-muted-ink); border-width: 1.5px 1.5px 0 0; }
.nq-menu .nq-ititle, .nq-menu .nq-isub { unicode-bidi: plaintext; }
.nq-menu .nq-item .nq-isub { font-size: 13px; white-space: normal; overflow-wrap: anywhere; }
.nq-menu .nq-item .nq-ititle { font-size: 14px; }
.nq-menu .nq-mrow .nq-ititle { font-size: 13px; white-space: normal; overflow-wrap: anywhere; }
.nq-menu .nq-mrow .nq-item { min-height: 36px; padding: 7px 5px; }
.nq-menu .nq-mrow .nq-item.nq-main { flex-grow: 2.4; }
.nq-menu .nq-chead .nq-ititle { font-size: 14px; white-space: normal; }
.nq-menu .nq-chead .nq-isub { font-size: 13px; margin-top: 2px; }
.nq-item { all: initial; box-sizing: border-box; display: block; width: 100%; padding: 8px 9px; border-radius: 7px;
  cursor: pointer; color: var(--nq-text); text-align: left; font: 500 13px/1.3 var(--nq-font); }
.nq-item:hover, .nq-item:focus { background: var(--nq-hover); outline: none; }
.nq-item:focus-visible { box-shadow: inset 0 0 0 2px var(--nq-primary); }
.nq-ititle { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.nq-isub { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 2px; font-size: 12px; color: var(--nq-muted-ink); font-weight: 400; }
.nq-mstatus { padding: 8px 9px 4px; color: var(--nq-ok-ink); font-weight: 600; }
.nq-mnote { display: block; margin-top: 3px; font-size: 12px; font-weight: 400; color: var(--nq-muted-ink); }
.nq-pw { display: block; margin: 4px 9px 6px; padding: 6px 8px; border-radius: 6px; background: var(--nq-bg2);
  font: 12.5px/1.35 ui-monospace, Consolas, monospace; word-break: break-all; user-select: all; }
.nq-mrow { display: flex; gap: 6px; padding: 4px 2px 2px; }
.nq-mrow .nq-item { flex: 1; min-width: 0; text-align: center; }
.nq-vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.nq-copybuf { position: fixed; left: -9999px; top: 0; width: 1px; height: 1px; opacity: 0; }
.nq-menu.nq-card { width: 332px; max-height: min(520px, calc(100vh - 16px)); padding: 12px; border-radius: 14px; }
.nq-opts { display: flex; flex-direction: column; gap: 8px; margin: 2px 0 10px; padding: 10px; border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--nq-text) 12%, transparent); }
.nq-len { display: flex; align-items: center; gap: 10px; font-size: 12px; font-weight: 600; cursor: default; }
.nq-range { flex: 1; min-width: 0; height: 18px; margin: 0; cursor: pointer; accent-color: var(--nq-primary); }
.nq-count { min-width: 28px; padding: 2px 0; border-radius: 6px; background: var(--nq-bg2); text-align: center;
  font-variant-numeric: tabular-nums; }
.nq-chips { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
.nq-chip { all: initial; box-sizing: border-box; padding: 6px 0; border-radius: 7px; cursor: pointer; text-align: center;
  font: 600 12px/1.2 ui-monospace, Consolas, monospace; color: var(--nq-muted-ink);
  border: 1px solid color-mix(in srgb, var(--nq-text) 18%, transparent); }
.nq-chip[aria-pressed="true"] { color: var(--nq-text); border-color: var(--nq-primary); background: color-mix(in srgb, var(--nq-primary) 18%, transparent); }
.nq-chip:disabled { cursor: default; }
.nq-check { all: initial; box-sizing: border-box; display: flex; align-items: center; gap: 8px; min-height: 28px; padding: 4px 0; cursor: pointer; color: var(--nq-text); font: 500 12px/1.3 var(--nq-font); }
.nq-check::before { content: ""; box-sizing: border-box; flex: none; width: 14px; height: 14px; border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--nq-text) 35%, transparent); }
.nq-check[aria-pressed="true"]::before { content: "✓"; display: flex; align-items: center; justify-content: center;
  border-color: var(--nq-primary); background: var(--nq-primary); color: var(--nq-on-primary); font: 700 10px/1 var(--nq-font); }
.nq-chip:focus-visible, .nq-check:focus-visible, .nq-range:focus-visible { outline: 2px solid var(--nq-primary); outline-offset: 2px; }
.nq-chead { display: flex; align-items: center; gap: 10px; padding: 0 2px 12px; }
.nq-chead .nq-smark { width: 28px; height: 28px; border-radius: 8px; background: var(--nq-primary); color: var(--nq-on-primary); }
.nq-chead .nq-smark svg { width: 19px; height: 19px; }
.nq-ctext { min-width: 0; }
.nq-ctext .nq-isub { margin-top: 0; }
.nq-card .nq-pw { margin: 0 0 8px; padding: 10px 11px; border: 1px solid var(--nq-line); border-radius: 8px; letter-spacing: .02em;
  font-size: 14px; text-align: center; }
.nq-pw-num { color: var(--nq-accent-ink); }
.nq-pw-sym { color: var(--nq-ok-ink); }
.nq-meter { display: flex; gap: 4px; padding: 0 1px; }
.nq-meter i { flex: 1; height: 4px; border-radius: 2px; background: color-mix(in srgb, var(--nq-text) 14%, transparent); transition: background .2s; }
.nq-meter[data-level="0"] i:nth-child(-n+1) { background: var(--nq-danger); }
.nq-meter[data-level="1"] i:nth-child(-n+2) { background: color-mix(in srgb, var(--nq-danger) 45%, var(--nq-success)); }
.nq-meter[data-level="2"] i:nth-child(-n+3), .nq-meter[data-level="3"] i { background: var(--nq-success); }
.nq-meta { padding: 5px 2px 6px; font-size: 12px; color: var(--nq-muted-ink); }
.nq-card .nq-mrow { padding: 2px 0 0; }
.nq-card .nq-mrow .nq-item { border: 1px solid color-mix(in srgb, var(--nq-text) 18%, transparent); border-radius: 8px; }
.nq-card .nq-mrow .nq-main { flex: 2; background: var(--nq-primary); border-color: var(--nq-primary); color: var(--nq-on-primary); }
.nq-card .nq-mrow .nq-main:hover, .nq-card .nq-mrow .nq-main:focus { background: var(--nq-primary-hover); }
.nq-card .nq-mrow .nq-main:focus-visible { box-shadow: 0 0 0 2px var(--nq-bg), 0 0 0 4px var(--nq-primary); }
.nq-card .nq-mstatus { padding: 2px 2px 8px; }
.nq-suggest { box-sizing: border-box; position: fixed; pointer-events: auto; padding: 3px; border-radius: 11px; container-type: inline-size;
  background: var(--nq-bg); color: var(--nq-text); border: 1px solid var(--nq-line); box-shadow: var(--nq-shadow);
  animation: nq-in .14s ease-out; }
.nq-sbtn { all: initial; box-sizing: border-box; display: flex; align-items: center; gap: 10px; width: 100%; padding: 2px 8px;
  border-radius: 7px; cursor: pointer; color: var(--nq-text); font: 600 13px/1.2 var(--nq-font); }
.nq-sbtn:hover, .nq-sbtn:focus { background: var(--nq-hover); outline: none; }
.nq-sbtn:focus-visible { box-shadow: inset 0 0 0 2px var(--nq-primary); }
.nq-smark { flex: none; width: 32px; height: 32px; border-radius: 9px; display: flex; align-items: center; justify-content: center;
  background: color-mix(in srgb, var(--nq-primary) 16%, transparent); color: var(--nq-primary); }
.nq-smark svg { width: 17px; height: 17px; display: block; }
.nq-slabel { flex: 1; min-width: 0; font-size: 14px; }
.nq-shost { display: block; font: 400 12px/1.25 var(--nq-font); margin-top: 1px; color: var(--nq-muted-ink);
  direction: ltr; unicode-bidi: isolate; overflow-wrap: anywhere; }
@container (max-width: 255px) { .nq-sbtn .nq-kbd { display: none; } }
.nq-kbd { flex: none; padding: 3px 6px; border-radius: 5px; border: 1px solid var(--nq-border); background: var(--nq-bg2);
  color: var(--nq-muted-ink); font: 500 12px/1 var(--nq-font); white-space: nowrap; }
.nq-warn { border-color: color-mix(in srgb, var(--nq-danger) 65%, var(--nq-border)); }
.nq-warn .nq-logo { background: color-mix(in srgb, var(--nq-danger) 16%, transparent); color: var(--nq-danger); }
.nq-body { margin-top: 10px; font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; }
.nq-body b { font-weight: 650; }
.nq-btn.nq-danger { background: var(--nq-danger); border-color: var(--nq-danger); color: var(--nq-bg); }
.nq-btn.nq-danger:hover { background: color-mix(in srgb, var(--nq-danger) 86%, var(--nq-text)); border-color: transparent; }
@keyframes nq-rot { to { transform: rotate(360deg); } }
@keyframes nq-pop { from { transform: scale(.6); } to { transform: none; } }
@keyframes nq-in { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .nq-icon, .nq-bar, .nq-bar.out, .nq-menu, .nq-suggest { animation: none !important; transition: none !important; }
  .nq-icon:hover { transform: none; }
  .nq-spin { animation: none !important; border-color: var(--nq-primary); border-style: dotted; }
  .nq-icon .nq-spin { border-color: var(--nq-on-primary); }
}`;

  let shadowHost = null, root = null, layer = null;
  const darkScheme = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  const applyThemeNow = () => { if (layer) NS.applyTheme(layer, cachedTheme, !!(darkScheme && darkScheme.matches)); };
  if (darkScheme && typeof darkScheme.addEventListener === "function") darkScheme.addEventListener("change", applyThemeNow);
  function ensureRoot() {
    if (!shadowHost) {
      shadowHost = document.createElement("div");
      const s = shadowHost.style;
      const set = (k, v) => s.setProperty(k, v, "important");
      set("all", "initial");
      set("position", "fixed"); set("top", "0"); set("left", "0"); set("width", "0"); set("height", "0");
      set("overflow", "visible"); set("z-index", "2147483647"); set("pointer-events", "none"); set("display", "block");
      root = shadowHost.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = CSS;
      root.appendChild(style);
      // Everything we draw goes in this layer; the theme variables are set on it
      // (inside the closed root, so the page can't override them).
      layer = document.createElement("div");
      layer.className = "nq-root";
      root.appendChild(layer);
      applyThemeNow();
    }
    if (!shadowHost.isConnected) document.documentElement.appendChild(shadowHost);
  }
  // Once per page, when the user first meets our UI (never on page load): ask the
  // background to refresh the Notiq app's theme. The message carries nothing; the
  // background throttles it (one host round trip a minute) and the result arrives
  // through chrome.storage. Only the top frame may ask.
  let themeNudged = false;
  function nudgeTheme() {
    if (themeNudged || !IS_TOP) return;
    themeNudged = true;
    send({ type: "theme" });
  }

  const SVG_NS = "http://www.w3.org/2000/svg";
  function svg(cls, paths) {
    const s = document.createElementNS(SVG_NS, "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "2.4");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true");
    if (cls) s.setAttribute("class", cls);
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, d.startsWith("C") ? "circle" : "path");
      if (d.startsWith("C")) {
        const [cx, cy, r] = d.slice(1).split(",");
        p.setAttribute("cx", cx); p.setAttribute("cy", cy); p.setAttribute("r", r);
      } else p.setAttribute("d", d);
      s.appendChild(p);
    }
    return s;
  }
  const KEY = ["C7.5,15.5,4.5", "M10.7 12.3 20 3", "M16.5 6.5l3 3", "M14 9l2 2"];
  // The field icon: Notiq's "n".
  const MARK = ["M7 17.5v-11", "M7 11c1.2-2.8 3.2-4.5 5.6-4.5 2.8 0 4.4 2 4.4 5.2v5.8"];
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  // ---------- inline icons ----------
  const iconLabel = (f) => (cardFields.has(f) ? "Fill card with Notiq" : codeFields.has(f) ? "Fill 2FA code with Notiq"
    : identityFields.has(f) ? "Fill identity with Notiq" : "Fill with Notiq");
  const icons = new Map(); // field -> { wrap, btn, tip, timer }
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => schedulePosition()) : null;
  let filling = false;

  function addIcon(field) {
    ensureRoot();
    const wrap = el("div", "nq-wrap");
    const btn = el("button", "nq-icon");
    btn.type = "button";
    btn.tabIndex = -1; // keyboard users have Alt+Shift+L; don't hijack the page's tab order
    btn.title = iconLabel(field);
    btn.setAttribute("aria-label", btn.title);
    const mark = svg("nq-mark", MARK);
    mark.setAttribute("stroke-width", "3.2");
    btn.appendChild(mark);
    btn.appendChild(el("span", "nq-spin"));
    btn.appendChild(svg("nq-ok", ["M5 12.5l4.5 4.5L19 7.5"]));
    btn.appendChild(svg("nq-err", ["M12 6v8", "M12 18v.5"]));
    const tip = el("div", "nq-tip");
    tip.setAttribute("role", "status");
    wrap.appendChild(btn);
    wrap.appendChild(tip);
    // Keep focus in the field; only a real user click may start a fill.
    btn.addEventListener("mousedown", (e) => e.preventDefault());
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted !== true) return;
      onIconClick(field);
    });
    // Right-click on the icon: its menu (fill, "Hide Notiq on this site").
    btn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted !== true) return;
      openIconMenu(field);
    });
    layer.appendChild(wrap);
    icons.set(field, { wrap, btn, tip, timer: 0 });
    if (ro) ro.observe(field);
  }
  function removeIcon(field) {
    const ic = icons.get(field);
    if (!ic) return;
    clearTimeout(ic.timer);
    ic.wrap.remove();
    icons.delete(field);
    if (ro) ro.unobserve(field);
    if (suggest && suggest.field === field) hideSuggest();
  }
  const clearIcons = () => { for (const f of Array.from(icons.keys())) removeIcon(f); };

  function setState(field, state, text) {
    const ic = icons.get(field);
    if (!ic) return;
    clearTimeout(ic.timer);
    const focused = ic.wrap.classList.contains("active") ? " active" : ""; // keep the focus highlight
    ic.wrap.className = `nq-wrap ${state}${text ? " has-tip" : ""}${focused}`;
    ic.tip.textContent = text || "";
    const label = iconLabel(field);
    ic.btn.title = label;
    ic.btn.setAttribute("aria-label", text ? `${label}: ${text}` : label);
    if (state === "done" || state === "error") {
      ic.timer = setTimeout(() => setState(field, "idle", ""), state === "done" ? 1800 : 5000);
    }
  }

  let rafPending = false;
  function schedulePosition() {
    if (rafPending || !icons.size) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; positionAll(); });
  }
  // The icon grows with the field (about half its height) and keeps the same gap to the
  // right edge as above and below, so it looks centred in short and tall fields alike.
  function iconBox(height) {
    const size = Math.max(ICON_MIN, Math.min(ICON_MAX, Math.round(height * 0.27) * 2, Math.floor(height) - 2));
    return { size, inset: Math.round(Math.max(4, Math.min(12, (height - size) / 2))) };
  }
  const holds = (a, b) => {
    for (let n = b, i = 0; n && i < 64; i++, n = FK.parentAcross(n)) if (n === a) return true;
    return false;
  };
  // The page's own control drawn inside the field's right end (show password, clear,
  // another extension's button) at this point, or null. Something wide is a label or
  // an overlay, not a control. pointer-events:none decorations can't be hit-tested.
  function blockerAt(field, r, x, y) {
    const tree = field.getRootNode();
    if (!tree || typeof tree.elementsFromPoint !== "function") return null;
    const top = tree.elementsFromPoint(x, y).find((n) => n !== shadowHost);
    if (!top || holds(top, field)) return null;
    const maxW = Math.max(64, r.height * 1.5), maxH = r.height + 12;
    let box = null;
    for (let n = top, i = 0; n && n.nodeType === 1 && i < 5 && !holds(n, field); i++, n = FK.parentAcross(n)) {
      const b = n.getBoundingClientRect();
      if (b.width > maxW || b.height > maxH) break;
      if (b.width >= 8 && b.height >= 8) box = b;
    }
    return box && box.left > r.left + r.width / 2 ? box : null;
  }
  // Left edge for the icon: the right inside edge, moved left past anything already there.
  function iconLeft(field, r, size, inset) {
    const home = r.right - size - inset;
    const y = r.top + r.height / 2;
    let left = home;
    for (let tries = 0; tries < 4; tries++) {
      let block = null;
      for (const x of [left + 2, left + size / 2, left + size - 2]) {
        const b = blockerAt(field, r, x, y);
        if (b && (!block || b.left < block.left)) block = b;
      }
      if (!block) return left;
      left = Math.min(block.left - size - 4, left - 4);
      if (left < r.left + r.width * 0.4) break; // no room: stay at the edge
    }
    return home;
  }
  function positionAll() {
    const vw = window.innerWidth, vh = window.innerHeight;
    const focus = activeField();
    for (const [field, ic] of Array.from(icons)) {
      if (!field.isConnected) { removeIcon(field); continue; }
      const boxes = codeFields.get(field);
      const r = boxes ? unionRect(boxes) : field.getBoundingClientRect();
      const minW = boxes ? 1 : codeFields.has(field) ? CODE_MIN_W : cardFields.has(field) ? cardMinW(field) : MIN_W;
      const onScreen = r.width >= minW && r.height >= MIN_H && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
      if (!onScreen) { ic.wrap.style.display = "none"; continue; }
      const { size, inset } = iconBox(r.height);
      ic.wrap.style.display = "block";
      ic.wrap.style.width = ic.wrap.style.height = `${size}px`;
      ic.wrap.classList.toggle("active", boxes ? boxes.includes(focus) : field === focus);
      // Split boxes are too small to hold it: it goes just after the last box (inside the viewport).
      let left;
      if (boxes) left = Math.min(vw - size - 2, r.right + 6);
      else if (getComputedStyle(field).direction === "rtl") left = r.left + inset;
      else left = iconLeft(field, r, size, inset);
      ic.wrap.style.left = `${Math.round(left)}px`;
      ic.wrap.style.top = `${Math.round(r.top + (r.height - size) / 2)}px`;
    }
    positionMenu();
    positionSuggest();
  }

  function unionRect(list) {
    const rs = list.filter((b) => b.isConnected).map((b) => b.getBoundingClientRect());
    if (!rs.length) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    const left = Math.min(...rs.map((x) => x.left)), right = Math.max(...rs.map((x) => x.right));
    const top = Math.min(...rs.map((x) => x.top)), bottom = Math.max(...rs.map((x) => x.bottom));
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }

  function scan() {
    styleCache = new Map();
    try { scanNow(); } finally { styleCache = null; }
  }
  function scanNow() {
    refreshShadows();
    cardFields = detectCards();
    maybeStepFill(); // after detectCards: a masked CVC field is never a password step
    if (!iconsOn()) {
      codeFields = new Map(); identityFields = new Map();
      // A right-click menu / shortcut action still running keeps its progress icon.
      for (const f of Array.from(icons.keys())) if (!(menuIcons.has(f) && f.isConnected)) removeIcon(f);
      noteScanResult(cardFields.size > 0 || anyVisiblePassword());
      schedulePosition();
      return;
    }
    const found = detect();
    identityFields = detectIdentities(found);
    for (const f of cardIconFields(cardFields)) found.add(f);
    codeFields = detectCodeFields();
    for (const f of codeFields.keys()) found.add(f);
    for (const f of identityFields.keys()) found.add(f);
    for (const f of menuIcons) if (f.isConnected) found.add(f); // a right-click menu action still running
    for (const f of Array.from(icons.keys())) if (!found.has(f)) removeIcon(f);
    for (const f of found) if (!icons.has(f)) addIcon(f);
    noteScanResult(found.size > 0 || cardFields.size > 0);
    schedulePosition();
    // A field that got focus before it was detected (autofocus, SPA): suggest now.
    if (pendingFocus && pendingFocus === activeField() && icons.has(pendingFocus)) {
      const f = pendingFocus;
      pendingFocus = null;
      maybeSuggest(f);
    }
  }

  // ---------- "Fill with Notiq" suggestion under a focused login field ----------
  // Shows no vault data at all: one button that does exactly what the key icon
  // does (so nothing is asked of Notiq until the user clicks it, and the fill
  // still needs approval in the app). Lives in the same closed shadow root.
  let suggest = null;      // { node, btn, field }
  let pendingFocus = null; // focused input not (yet) detected as a login field
  let typedField = null;   // the field the user typed into since it got focus
  let quiet = 0;           // >0 while we move focus ourselves (fills, menus)
  const dismissedFields = new WeakSet(); // Esc: no suggestion on that field again on this page
  function focusQuietly(f, opts) {
    quiet++;
    try { f.focus(opts); } finally { quiet--; }
  }
  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });
  // An empty new-password field gets the password card instead of "Fill with Notiq". It
  // holds nothing from the vault, so it doesn't wait for "Suggest on field focus".
  function offerPassword(field) {
    if (!icons.has(field) || !iconsOn() || filling || dismissedFields.has(field) || typedField === field || field.value) return;
    if (!menu || menu.field !== field) openNewPasswordMenu(field, newPasswordInfo(field), true);
  }
  function maybeSuggest(field) {
    if (quiet || !isInput(field)) return;
    if (isPassword(field) && newPasswordInfo(field)) { hideSuggest(); offerPassword(field); return; }
    const ok = NS.shouldSuggest({
      showIcon: iconsOn(), suggestOnFocus: settings.suggestOnFocus, detected: icons.has(field) && !codeFields.has(field),
      dismissed: dismissedFields.has(field), menuOpen: !!menu, filling, typed: typedField === field,
      rect: field.getBoundingClientRect(), viewport: viewport(),
    });
    if (!ok) { if (suggest && suggest.field === field) hideSuggest(); return; }
    if (suggest && suggest.field === field) { positionSuggest(); return; }
    hideSuggest();
    ensureRoot();
    const node = el("div", "nq-suggest");
    node.setAttribute("role", "menu");
    node.setAttribute("aria-label", "Notiq");
    node.addEventListener("mousedown", (e) => e.preventDefault()); // never take focus from the field
    const btn = el("button", "nq-sbtn");
    btn.type = "button";
    btn.tabIndex = -1; // reached with ArrowDown from the field
    btn.setAttribute("role", "menuitem");
    const mark = el("span", "nq-smark");
    mark.appendChild(svg("", KEY));
    btn.appendChild(mark);
    const fields = inputsIn(field.form || scopeOf(field)).filter(usable);
    const preview = codeFields.has(field) ? "2FA code" : fields.some(isPassword)
      ? (fields.some(i => !isPassword(i) && isInput(i) && ["text","email","tel"].includes(i.type)) ? "Username + password" : "Password")
      : "Username";
    const label = el("span", "nq-slabel", preview);
    btn.title = "Fill with Notiq · " + preview + " · " + location.host;
    btn.setAttribute("aria-label", btn.title);
    label.appendChild(el("span", "nq-shost", location.host));
    btn.appendChild(label);
    btn.appendChild(el("span", "nq-kbd", "Alt+Shift+L"));
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted !== true) return;
      const fromKeyboard = root.activeElement === btn;
      hideSuggest();
      if (!field.isConnected || !icons.has(field)) return;
      if (fromKeyboard) focusQuietly(field, { preventScroll: true }); // back to the field first
      onIconClick(field);
    });
    btn.addEventListener("keydown", (e) => {
      if (e.isTrusted !== true) return;
      if (e.key !== "ArrowUp" && e.key !== "Tab") return; // Enter/Space click; Esc is handled in onKeydown
      e.preventDefault();
      e.stopPropagation();
      if (field.isConnected) focusQuietly(field, { preventScroll: true });
    });
    node.appendChild(btn);
    layer.appendChild(node);
    suggest = { node, btn, field };
    positionSuggest();
    nudgeTheme();
  }
  function hideSuggest() {
    if (!suggest) return;
    const s = suggest;
    suggest = null;
    s.node.remove();
  }
  function positionSuggest() {
    if (!suggest) return;
    const { node, field } = suggest;
    if (!field.isConnected || !icons.has(field) || !iconsOn() || !settings.suggestOnFocus) { hideSuggest(); return; }
    node.style.display = "block";
    const r = field.getBoundingClientRect();
    // Measure after setting the final width so a long domain can wrap above the field.
    const bounds = viewport();
    const initial = NS.suggestPosition(r, 0, bounds);
    if (initial) node.style.width = initial.width + "px";
    // Keep nearby fields, their labels and submit controls clickable. Measure
    // again on scroll/resize because compact forms can reflow while focused.
    const controls = new Set([...icons.keys(), ...deepAll(scopeOf(field), "input, select, textarea, button")]);
    const avoid = [];
    for (const control of controls) {
      const box = control.getBoundingClientRect();
      if (!box.width || !box.height || box.bottom < 0 || box.top > bounds.height) continue;
      if (control !== field) avoid.push(box);
      for (const label of control.labels || []) avoid.push(label.getBoundingClientRect());
    }
    if (bar) avoid.push(bar.node.getBoundingClientRect());
    const pos = NS.suggestPosition(r, node.offsetHeight || 40, bounds, { avoid });
    if (!pos || r.width < MIN_W || r.height < MIN_H) { node.style.display = "none"; return; }
    node.style.width = `${pos.width}px`;
    node.style.left = `${pos.left}px`;
    node.style.top = `${pos.top}px`;
  }
  function dismissSuggest(refocus) {
    if (!suggest) return;
    const f = suggest.field;
    dismissedFields.add(f);
    hideSuggest();
    if (refocus && f.isConnected) focusQuietly(f, { preventScroll: true });
  }
  function onFocusIn(e) {
    const t = realTarget(e);
    // Focus in an input always gets a prompt scan, and wakes a backed-off observer
    // (a login form shown by a class/style change is found this way).
    if (isInput(t)) wakeScans(); else scheduleScan();
    schedulePosition();
    if (t === shadowHost) return; // focus moved into our own UI
    if (suggest && suggest.field !== t) hideSuggest();
    if (menu && menu.auto && menu.field !== t && !quiet) closeMenu(false);
    if (quiet || !isInput(t)) return;
    typedField = null;
    if (icons.has(t)) { pendingFocus = null; maybeSuggest(t); } else pendingFocus = t;
  }
  function onInput(e) {
    if (e.isTrusted !== true) return;
    const t = realTarget(e);
    if (!isInput(t)) return;
    typedField = t; // typing means the user isn't after the suggestion
    if (isPassword(t)) typedPasswords.add(t);
    if (suggest && suggest.field === t) hideSuggest();
    if (menu && menu.auto && menu.field === t) closeMenu(false);
  }

  // ---------- small menu next to an icon (generator, account chooser) ----------
  let menu = null; // { node, field, cleanup }
  const menuItems = (node) => Array.from(node.querySelectorAll(".nq-item"));
  function closeMenu(refocus) {
    if (!menu) return;
    const m = menu;
    menu = null;
    if (m.cleanup) m.cleanup();
    m.node.remove();
    if (refocus && m.field.isConnected) { try { focusQuietly(m.field, { preventScroll: true }); } catch { /* ignore */ } }
  }
  function positionMenu() {
    if (!menu) return;
    const { node, field } = menu;
    if (!field.isConnected) { closeMenu(false); return; }
    const r = field.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) { node.style.display = "none"; return; }
    node.style.display = "block";
    const above = r.top - 12, below = vh - r.bottom - 12;
    const available = Math.max(above, below);
    node.style.maxHeight = Math.min(node.classList.contains("nq-card") ? 520 : 380, Math.max(96, available), Math.max(0, vh - 16)) + "px";
    const w = node.offsetWidth, h = node.offsetHeight;
    // A card lines up with the field's start; a small menu with the icon at its end.
    const left = Math.max(8, Math.min(vw - w - 8, node.classList.contains("nq-card") ? r.left : r.right - w));
    let top = r.bottom + 4;
    if (top + h > vh - 8 && r.top - h - 4 >= 8) top = r.top - h - 4;
    node.style.left = `${Math.round(left)}px`;
    node.style.top = Math.max(8, Math.min(Math.round(top), vh - h - 8)) + "px";
  }
  function menuItem(title, sub, fn) {
    const b = el("button", "nq-item");
    b.type = "button";
    b.tabIndex = -1;
    b.setAttribute("role", "menuitem");
    b.appendChild(el("span", "nq-ititle", title));
    if (sub) b.appendChild(el("span", "nq-isub", sub));
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted !== true) return;
      fn(b);
    });
    return b;
  }
  function focusItem(node, k) {
    const items = menuItems(node);
    if (!items.length) return;
    const item = items[(k + items.length) % items.length];
    item.focus({ preventScroll: true });
    const bounds = node.getBoundingClientRect(), row = item.getBoundingClientRect();
    if (row.bottom > bounds.bottom) node.scrollTop += row.bottom - bounds.bottom + 4;
    else if (row.top < bounds.top) node.scrollTop -= bounds.top - row.top + 4;
  }
  // build(node) fills the menu; the first item gets keyboard focus.
  // `auto`: opened by focusing the field, so focus stays there and typing or leaving closes it.
  function openMenu(field, label, build, auto = false) {
    closeMenu(false);
    ensureRoot();
    const node = el("div", "nq-menu");
    node.setAttribute("role", "menu");
    node.setAttribute("aria-label", label);
    // Focus stays in the page's field, except that dragging the length slider needs the mouse press.
    node.addEventListener("mousedown", (e) => { if (!(e.target && e.target.type === "range")) e.preventDefault(); });
    node.addEventListener("keydown", (e) => {
      if (e.isTrusted !== true) return;
      if (e.target && e.target.type === "range" && e.key !== "Escape") return; // arrows move the slider
      const items = menuItems(node);
      const at = items.indexOf(root.activeElement);
      const handled = { ArrowDown: () => focusItem(node, at + 1), ArrowUp: () => focusItem(node, at < 0 ? -1 : at - 1),
        Home: () => focusItem(node, 0), End: () => focusItem(node, -1),
        Escape: () => { if (menu && menu.auto) dismissedFields.add(field); closeMenu(true); }, Tab: () => closeMenu(true) }[e.key];
      if (!handled) return;
      e.preventDefault();
      e.stopPropagation();
      handled();
    });
    hideSuggest();
    layer.appendChild(node);
    menu = { node, field, auto, cleanup: null };
    build(node);
    if (!node.classList.contains("nq-card")) {
      node.prepend(cardHead(label === "Notiq" ? "Notiq Autofill" : label, location.host));
    }
    positionMenu();
    if (!auto) focusItem(node, 0);
  }

  // ---------- strong password generator (local only) ----------
  // NotiqFill.generateFor (fillkit.js): 20 characters from upper/lower/digits/symbols
  // without look-alikes, unless the site's maxlength / minlength / passwordrules /
  // simple pattern say otherwise (then the longest allowed up to 20, never under 12
  // unless the site's maximum is lower, only allowed characters, every required class).
  // Constraints that can't be met fall back to the default and say so.
  const constraintsOf = (fields) => FK.mergeConstraints(fields.map((f) => ({
    maxLength: f.maxLength, minLength: f.minLength, rules: attr(f, "passwordrules"), pattern: attr(f, "pattern"),
  })));
  // The user's generator settings (length, kinds of characters): the same ones as the toolbar popup's generator,
  // in chrome.storage.local `genOptions`. The site's own limits still win over them.
  const GEN = globalThis.NotiqGen;
  let genOptions = GEN.sanitize(null);
  const makePassword = (rules) => FK.generateFor(rules, {
    length: genOptions.length, floor: Math.min(FK.MIN_LEN, genOptions.length), classes: GEN.pools(genOptions),
  });
  const saveGenOptions = () => {
    try { chrome.storage.local.set({ genOptions }); } catch { /* the choice just isn't remembered */ }
  };

  // The card's settings: a length slider, one switch per kind of character and "no look-alikes".
  const GEN_KINDS = [["lower", "a-z", "Lowercase letters"], ["upper", "A-Z", "Capital letters"],
    ["digits", "0-9", "Numbers"], ["symbols", "!@#", "Symbols"]];
  function generatorSettings(changed) {
    const box = el("div", "nq-opts");
    const lenRow = el("label", "nq-len");
    lenRow.appendChild(el("span", "nq-olabel", "Length"));
    const range = el("input", "nq-range");
    range.type = "range";
    range.min = String(GEN.MIN_LENGTH);
    range.max = String(GEN.MAX_LENGTH);
    range.setAttribute("aria-label", "Password length");
    const count = el("span", "nq-count");
    lenRow.appendChild(range);
    lenRow.appendChild(count);
    box.appendChild(lenRow);
    const chips = el("div", "nq-chips");
    chips.setAttribute("role", "group");
    chips.setAttribute("aria-label", "Characters to use");
    const toggle = (key, text, name, cls) => {
      const b = el("button", cls, text);
      b.type = "button";
      b.title = name;
      b.setAttribute("aria-label", name);
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.isTrusted !== true) return;
        genOptions = GEN.sanitize({ ...genOptions, [key]: !genOptions[key] });
        paint();
        saveGenOptions();
        changed();
      });
      return b;
    };
    const kinds = GEN_KINDS.map(([key, text, name]) => [key, toggle(key, text, name, "nq-chip")]);
    for (const [, b] of kinds) chips.appendChild(b);
    box.appendChild(chips);
    const plain = toggle("avoidAmbiguous", "Avoid look-alikes (l I 1 O 0)", "Avoid look-alike characters", "nq-check");
    box.appendChild(plain);
    function paint() {
      range.value = String(genOptions.length);
      count.textContent = String(genOptions.length);
      const on = GEN_KINDS.filter(([key]) => genOptions[key]);
      for (const [key, b] of kinds) {
        b.setAttribute("aria-pressed", genOptions[key] ? "true" : "false");
        b.disabled = on.length === 1 && genOptions[key]; // one kind always stays on
      }
      plain.setAttribute("aria-pressed", genOptions.avoidAmbiguous ? "true" : "false");
    }
    range.addEventListener("input", (e) => {
      if (e.isTrusted !== true) return;
      genOptions = GEN.sanitize({ ...genOptions, length: range.value });
      count.textContent = String(genOptions.length);
      changed();
    });
    range.addEventListener("change", (e) => { if (e.isTrusted === true) saveGenOptions(); });
    paint();
    return box;
  }
  // The password, coloured by kind (digits, symbols) so it can be read and checked.
  function paintPassword(box, pw) {
    box.textContent = "";
    for (const run of pw.match(/[A-Za-z]+|[0-9]+|[^A-Za-z0-9]+/g) || []) {
      box.appendChild(el("span", /^[0-9]/.test(run) ? "nq-pw-num" : /^[A-Za-z]/.test(run) ? "" : "nq-pw-sym", run));
    }
  }
  // 0–3 from the entropy of what was actually made (a short site limit shows as weaker).
  function strengthOf(pw) {
    const pool = (/[a-z]/.test(pw) ? 25 : 0) + (/[A-Z]/.test(pw) ? 24 : 0) + (/[0-9]/.test(pw) ? 8 : 0) + (/[^A-Za-z0-9]/.test(pw) ? 13 : 0);
    const bits = pw.length * Math.log2(pool || 1);
    const level = bits < 45 ? 0 : bits < 65 ? 1 : bits < 90 ? 2 : 3;
    return { level, label: ["Weak", "Fair", "Strong", "Very strong"][level] };
  }
  // Copies a generated password on the user's click. The page's clipboard API first; when the page or its frame
  // blocks it, a hidden text box in our own shadow root and the "copy" command (still inside the same click).
  // The extension has no clipboard permission, so there is no timed clear (as in the toolbar popup's generator).
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
    } catch { /* fall back below */ }
    const ta = el("textarea", "nq-copybuf");
    ta.value = text;
    ta.setAttribute("aria-hidden", "true");
    ta.tabIndex = -1;
    layer.appendChild(ta);
    let ok = false;
    const back = root && root.activeElement;
    try { ta.focus({ preventScroll: true }); ta.select(); ok = document.execCommand("copy"); } catch { ok = false; }
    ta.value = "";
    ta.remove();
    if (back && back.isConnected) { try { back.focus({ preventScroll: true }); } catch { /* ignore */ } }
    return ok;
  }
  // Says a result out loud for screen readers: a polite live region inside the menu, made before its text is set.
  function announce(from, text) {
    const host = from.closest(".nq-menu");
    if (!host) return;
    let live = host.querySelector(".nq-vh[role=status]");
    if (!live) {
      live = el("span", "nq-vh");
      live.setAttribute("role", "status");
      host.appendChild(live);
    }
    live.textContent = "";
    setTimeout(() => { if (live.isConnected) live.textContent = text; }, 60);
  }
  // A "Copy" button for the menu row; `get` returns the password to copy right now (or null).
  function copyItem(get) {
    let timer = 0;
    const b = menuItem("Copy", null, async () => {
      const pw = get();
      if (!pw) return;
      const ok = await copyText(pw);
      if (!b.isConnected) return;
      b.firstChild.textContent = ok ? "Copied" : "Not copied";
      announce(b, ok ? "Password copied. Clear your clipboard when you're done." : "This page blocked copying. Use the password instead.");
      b.title = ok ? "Copied. Clear your clipboard when you're done." : "This page blocked copying. Use the password instead.";
      clearTimeout(timer);
      timer = setTimeout(() => { if (b.isConnected) b.firstChild.textContent = "Copy"; }, 1600);
    });
    b.title = "Copy this password";
    return b;
  }
  const cardHead = (title, sub) => {
    const head = el("div", "nq-chead");
    const logo = el("span", "nq-smark");
    const mark = svg("", MARK);
    mark.setAttribute("stroke-width", "3.2");
    logo.appendChild(mark);
    const text = el("span", "nq-ctext");
    text.appendChild(el("span", "nq-ititle", title));
    text.appendChild(el("span", "nq-isub", sub));
    head.appendChild(logo);
    head.appendChild(text);
    return head;
  };
  // The card for a new-password field: a ready password to read, use or replace.
  function openNewPasswordMenu(field, info, auto = false) {
    openMenu(field, "Notiq password options", (node) => {
      node.classList.add("nq-card");
      const rules = constraintsOf(info.targets);
      let gen = makePassword(rules);
      node.appendChild(cardHead("Suggested strong password", "Made on this device"));
      const box = el("div", "nq-pw nq-preview");
      const meter = el("div", "nq-meter");
      for (let i = 0; i < 4; i++) meter.appendChild(el("i"));
      const meta = el("div", "nq-meta");
      const show = () => {
        paintPassword(box, gen.password);
        const s = strengthOf(gen.password);
        meter.setAttribute("data-level", String(s.level));
        // Said whenever the site's limits made it differ from the length asked for.
        const fitted = gen.limited && !gen.fallback ? " · fits this site's rules" : "";
        meta.textContent = `${gen.password.length} characters · ${s.label}${fitted}`;
      };
      show();
      node.appendChild(box);
      node.appendChild(meter);
      node.appendChild(meta);
      node.appendChild(generatorSettings(() => { gen = makePassword(rules); show(); positionMenu(); }));
      const row = el("div", "nq-mrow");
      const use = menuItem("Use this password", null, () => generateInto(field, null, gen));
      use.classList.add("nq-main");
      row.appendChild(use);
      row.appendChild(menuItem("New one", null, () => { gen = makePassword(rules); show(); }));
      row.appendChild(copyItem(() => gen && gen.password));
      node.appendChild(row);
      if (info.current) {
        const cur = info.current;
        node.appendChild(menuItem("Fill saved login", "Asks Notiq for approval", () => { closeMenu(false); doFill(cur, field); }));
      }
      menu.cleanup = () => { box.textContent = ""; gen = null; };
    }, auto);
  }

  // ---------- the icon's own menu (right-click on the icon): fill, "Hide Notiq on this site" ----------
  // "Hide" stores the top page's host in chrome.storage.local `hiddenSites` (the background takes it from the
  // tab's URL, never from this message); the icons and the focus suggestion then stay away from this site. The
  // toolbar button, Alt+Shift+L and the right-click menu still work here; the popup can undo it.
  function addHideItem(node) {
    if (!iconsOn()) return;
    node.appendChild(menuItem("Hide Notiq on this site", "The toolbar button and Alt+Shift+L still work",
      () => { closeMenu(true); send({ type: "hideSite" }); }));
  }
  function openIconMenu(field) {
    if (filling) return;
    hideSuggest();
    nudgeTheme();
    openMenu(field, "Notiq", (node) => {
      node.appendChild(menuItem(iconLabel(field), "Asks Notiq for approval", () => { closeMenu(false); onIconClick(field); }));
      addHideItem(node);
    });
  }
  // `only`: the fields to fill instead of the field's form (the right-click menu's "Generate password").
  // `preset`: the password the card showed.
  function generateInto(field, only, preset) {
    const info = only ? null : newPasswordInfo(field);
    const targets = only ? only.filter((i) => i.isConnected && shown(i) && !i.readOnly)
      : info ? info.targets.filter((i) => i.isConnected && usable(i)) : [];
    if (!targets.length || !menu) { closeMenu(true); setState(field, "error", TEXT.no_fields); return; }
    let gen = preset || makePassword(constraintsOf(targets));
    let pw = gen.password;
    for (const t of targets) setValue(t, pw);
    // What the page kept must be exactly what we generated (a script may cut it to its own limit):
    // retry once at the length it kept, else clear the fields rather than leave a password nobody knows.
    const kept = targets.map((t) => t.value);
    if (kept.some((v) => v !== pw)) {
      const short = kept.find((v) => v !== pw) || "";
      if (short.length > 0 && short.length < pw.length) {
        gen = makePassword({ ...constraintsOf(targets), maxLength: short.length });
        pw = gen.password;
        for (const t of targets) setValue(t, pw);
      }
      if (targets.some((t) => t.value !== pw)) {
        for (const t of targets) setValue(t, "");
        pw = null;
        closeMenu(true);
        setState(field, "error", "This site changed the generated password. Type one yourself.");
        return;
      }
    }
    setState(field, "done", "");
    // The password stays in this closure / the fields only: nothing is sent
    // until the user submits the form and the normal save offer runs.
    const node = menu.node;
    if (menu.cleanup) menu.cleanup();
    menu.auto = false; // from here it stays until Done / Esc
    node.textContent = "";
    node.classList.add("nq-card");
    const status = el("div", "nq-mstatus", targets.length > 1 ? `Strong password filled in ${targets.length} fields` : "Strong password filled");
    status.setAttribute("role", "status");
    if (gen.fallback) {
      status.appendChild(el("span", "nq-mnote", "This site's password rules couldn't be met, so Notiq's default was used. Check it is accepted."));
    } else if (gen.limited) {
      status.appendChild(el("span", "nq-mnote", `${pw.length} characters, to fit this site's rules`));
    }
    const box = el("span", "nq-pw");
    const row = el("div", "nq-mrow");
    const show = menuItem("Show", null, () => {
      const on = show.getAttribute("aria-pressed") !== "true";
      show.setAttribute("aria-pressed", on ? "true" : "false");
      show.firstChild.textContent = on ? "Hide" : "Show";
      if (on && pw) { paintPassword(box, pw); node.insertBefore(box, row); } else { box.textContent = ""; box.remove(); }
      positionMenu();
    });
    show.setAttribute("aria-pressed", "false");
    row.appendChild(show);
    row.appendChild(copyItem(() => pw));
    row.appendChild(menuItem("Done", null, () => closeMenu(true)));
    if (settings.offerSave && !only) status.appendChild(el("span", "nq-mnote", "Notiq will offer to save it when you submit."));
    node.appendChild(status);
    node.appendChild(row);
    menu.cleanup = () => { box.textContent = ""; pw = null; };
    positionMenu();
    focusItem(node, 0);
  }

  // ---------- account chooser (several logins match) ----------
  function validChoices(list) {
    if (!Array.isArray(list) || !list.length || list.length > MAX_CHOICES) return null;
    const out = [];
    for (const c of list) {
      if (!c || typeof c !== "object" || typeof c.account !== "string" || typeof c.title !== "string" || typeof c.username !== "string") return null;
      if (!c.account || c.account.length > 256 || c.title.length > 200 || c.username.length > MAX_USER) return null;
      out.push({ account: c.account, title: clean(c.title, 200), username: clean(c.username, MAX_USER) });
    }
    return out;
  }
  // pick(choice) runs the follow-up request for the chosen login.
  function openChooser(field, list, pick) {
    openMenu(field, "Choose a login", (node) => {
      node.appendChild(el("div", "nq-mstatus", "Matches for " + location.host));
      for (const c of list) {
        node.appendChild(menuItem(c.title || c.username || "Login", c.title ? c.username || "no username" : "",
          () => { closeMenu(false); pick(c); }));
      }
    });
  }

  // ---------- fill (only after a trusted click on our icon) ----------
  // Sets the value through the native setter (so React & co. notice) and fires the events a
  // typed value would: keydown / input / keyup (composed, like real ones, so listeners outside a
  // shadow root hear them too; some masked and React inputs only commit on a key event), then change.
  function setValue(input, value) {
    const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value");
    focusQuietly(input);
    const key = value ? value[value.length - 1] : "";
    if (key) input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, composed: true }));
    if (d && d.set) d.set.call(input, value); else input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    if (key) input.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true, composed: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function fillOtpBoxes(boxes, code) {
    boxes.forEach((b, k) => {
      const ch = code[k];
      const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(b), "value");
      focusQuietly(b);
      b.dispatchEvent(new KeyboardEvent("keydown", { key: ch, bubbles: true, cancelable: true }));
      if (d && d.set) d.set.call(b, ch); else b.value = ch;
      b.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ch }));
      b.dispatchEvent(new KeyboardEvent("keyup", { key: ch, bubbles: true }));
      b.dispatchEvent(new Event("change", { bubbles: true }));
    });
    focusQuietly(boxes[boxes.length - 1]);
  }
  // cred: { username, password, code, fields?, host? }; `clicked`: the field whose icon the user clicked (if any).
  function fillFields(anchor, cred, clicked) {
    let pw = isPassword(anchor) ? anchor : inputsIn(anchor.form || scopeOf(anchor)).find((i) => isPassword(i) && usable(i)) || null;
    let n = 0;
    const used = new Set(); // the login's own fields: custom fields never go there
    if (pw) {
      const before = beforeIn(inputsIn(scopeOf(pw)), pw).filter((i) => isTextual(i) && !isOtp(i) && shown(i) && !i.readOnly);
      const user = !isPassword(anchor) ? anchor : before[before.length - 1] || null;
      if (user && cred.username) { setValue(user, cred.username); n++; used.add(user); }
      setValue(pw, cred.password); n++; used.add(pw);
    } else if (cred.username) {
      setValue(anchor, cred.username); n++; used.add(anchor);
    }
    if (cred.code) {
      const boxes = otpBoxes();
      if (boxes && boxes.length === cred.code.length && /^[0-9A-Za-z]+$/.test(cred.code)) {
        fillOtpBoxes(boxes, cred.code); n++;
        for (const b of boxes) used.add(b);
      } else {
        const otp = inputsIn(document).find((i) => isTextual(i) && isOtp(i) && i.maxLength !== 1 && shown(i) && !i.readOnly);
        if (otp) { setValue(otp, cred.code); n++; used.add(otp); }
      }
    }
    n += fillCustomFields(cred.fields, used, clicked, cred.host, (pw || anchor).form || document);
    if (n) filled = { username: cred.username || "", password: cred.password || "" };
    return n;
  }

  // ---------- custom fields (filled with the login, by name) ----------
  // `fields`: the login's custom fields [{ name, value, secret }], already validated by the background.
  // A visible, editable text field whose label / aria-label / placeholder / name / id names one of them
  // (NotiqFill.matchCustomFields: normalised whole-name match) gets its value. Never the login's own
  // username / password / 2FA fields (`used`), never one-time-code, new-password or card fields, never a
  // hidden field, and never a field that already holds something unless it is the one the user clicked.
  // Secret fields only when the login was approved for this page's own site (`host`, the same rule as
  // its password: the page and this frame are on that site). `scope`: the login's form (other forms on
  // the page are left alone), or the whole frame for formless pages.
  function fillCustomFields(fields, used, clicked, host, scope) {
    if (!Array.isArray(fields) || !fields.length) return 0;
    const ownSite = typeof host === "string" && host === topHost() && sameSite(pageHost(), host);
    const els = deepAll(scope || document, "input, textarea").filter((el) => {
      if (!FK.customFillable(el) || used.has(el) || cardFields.has(el) || el.readOnly || !shown(el)) return false;
      const ac = acOf(el);
      if (ac.includes("one-time-code") || ac.includes("new-password") || isOtp(el) || el.maxLength === 1) return false;
      return true;
    });
    const plan = FK.matchCustomFields(fields, els.map((el) => ({
      texts: FK.describeField(el), value: el.value, clicked: el === clicked, excluded: false,
    })), { allowSecret: ownSite });
    if (!plan.length) return 0;
    const back = activeField();
    for (const p of plan) setValue(els[p.field], fields[p.custom].value);
    if (back && back.isConnected && back !== activeField()) focusQuietly(back);
    return plan.length;
  }
  function onIconClick(field) {
    hideSuggest();
    nudgeTheme();
    if (menu && menu.field === field) { closeMenu(true); return; }
    closeMenu(false);
    if (filling) return;
    if (codeFields.has(field)) { doCodeFill(field); return; }
    if (cardFields.has(field)) { doCardFill(field); return; }
    if (identityFields.has(field)) { openIdentityChooser(field); return; }
    const info = newPasswordInfo(field);
    if (info) openNewPasswordMenu(field, info);
    else doFill(field, field);
  }
  // anchor: the field the credentials are filled around; field: the icon that shows progress.
  async function doFill(anchor, field, account) {
    if (filling) return;
    filling = true;
    hideSuggest();
    setState(field, "waiting", "Approve in Notiq");
    const step = usernameOnlyPage(anchor);
    const req = account ? { type: "fill", account } : { type: "fill" };
    if (step) req.step = true; // the background holds the password for the next page
    const res = await send(req);
    filling = false;
    if (res && res.choose !== undefined) {
      const list = validChoices(res.choose);
      if (!list || !field.isConnected || !anchor.isConnected || account) { setState(field, "error", GENERIC); return; }
      setState(field, "idle", "");
      openChooser(field, list, (c) => doFill(anchor, field, c.account));
      return;
    }
    if (res.ok && typeof res.password === "string" && res.host === topHost() && field.isConnected && anchor.isConnected) {
      const n = fillFields(anchor, {
        username: typeof res.username === "string" ? res.username : "",
        password: res.password,
        code: typeof res.code === "string" ? res.code : "",
        fields: NS.validCustomFields(res.fields), host: res.host,
      }, field);
      if (step && !n) send({ type: "stepCancel" });
      const why = !isPassword(anchor) && !res.username ? TEXT.no_username : TEXT.no_fields;
      setState(field, n ? "done" : "error", n ? "Filled" : why);
    } else {
      if (step && res.ok) send({ type: "stepCancel" });
      setState(field, "error", res.ok ? GENERIC : errText(res.error));
    }
  }

  // ---------- one-time code only (separate 2FA page; trusted click on a code field's icon) ----------
  // The background asks Notiq with intent "code": only logins with a 2FA secret count, the
  // usual approval / 5-minute trust applies, and the reply carries the code, never a password.
  async function doCodeFill(field, account) {
    if (filling) return;
    filling = true;
    hideSuggest();
    setState(field, "waiting", "Approve in Notiq");
    const res = await send(account ? { type: "fill", intent: "code", account } : { type: "fill", intent: "code" });
    filling = false;
    if (res && res.choose !== undefined) {
      const list = validChoices(res.choose);
      if (!list || !field.isConnected || account) { setState(field, "error", GENERIC); return; }
      setState(field, "idle", "");
      openChooser(field, list, (c) => doCodeFill(field, c.account));
      return;
    }
    if (res.ok && typeof res.code === "string" && res.host === topHost() && field.isConnected) {
      const n = fillCode(field, res.code);
      setState(field, n ? "done" : "error", n ? "Code filled" : TEXT.bad_code);
    } else {
      setState(field, "error", res.ok ? GENERIC : errText(res.error));
    }
  }
  // Split boxes get one character each (the code must have exactly as many characters).
  function fillCode(field, code) {
    if (!/^[0-9A-Za-z]{4,10}$/.test(code)) return 0;
    const boxes = codeFields.get(field);
    if (boxes) {
      if (boxes.length !== code.length || !boxes.every((b) => b.isConnected)) return 0;
      fillOtpBoxes(boxes, code);
      return 1;
    }
    if (field.maxLength > 0 && field.maxLength < code.length) return 0;
    setValue(field, code);
    return 1;
  }

  // ---------- payment cards (only after a trusted click on a card field's icon, or "Fill card" in the menu) ----------
  // Card fields are found by their autocomplete tokens (cc-number, cc-exp, cc-exp-month, cc-exp-year,
  // cc-name, cc-csc) or by name / id / placeholder / label hints (NotiqShared.cardFieldKind). A field
  // found by hints alone counts only when this frame also shows a card number field. The icon sits in
  // every visible, editable card input (number, name, expiry, CVC; the short ones from CARD_MIN_W wide).
  // A number found only by its digit-mask placeholder counts only next to an expiry or CVC field
  // (NotiqShared.cardFieldsKept). Cross-site payment
  // iframes (Stripe and the like) never get here: the frame check at the top quits first, and the
  // background re-checks the sender. The card is kept in local variables for the fill only.
  let cardFields = new Map(); // field -> kind, refreshed by scan()
  const CARD_MIN_W = 56, MAX_CARD_ICONS = 8;
  const cardMinW = (f) => (cardFields.get(f) === "number" ? MIN_W : CARD_MIN_W);

  // The field's <label>s, aria-label and aria-labelledby texts (in the field's own tree).
  function labelOf(f) {
    let t = attr(f, "aria-label");
    try { for (const l of Array.from(f.labels || []).slice(0, 4)) t += ` ${l.textContent || ""}`; } catch { /* no labels */ }
    const by = attr(f, "aria-labelledby");
    if (by) {
      let root = null;
      try { root = f.getRootNode ? f.getRootNode() : null; } catch { root = null; }
      for (const id of by.split(/\s+/).filter(Boolean).slice(0, 4)) {
        let n = null;
        try { n = root && root.getElementById ? root.getElementById(id) : null; } catch { n = null; }
        if (n) t += ` ${String(n.textContent || "").slice(0, 200)}`;
      }
    }
    return t.replace(/\s+/g, " ").trim().slice(0, 200);
  }
  function cardKindOf(f) {
    if (!f || (f.tagName !== "INPUT" && f.tagName !== "SELECT")) return null;
    return NS.cardFieldKind({
      tag: f.tagName, type: f.tagName === "SELECT" ? "select" : typeOf(f), autocomplete: attr(f, "autocomplete"),
      name: f.name, id: f.id, placeholder: attr(f, "placeholder"), label: labelOf(f),
    });
  }
  function detectCards() {
    const found = [];
    for (const f of deepAll(document, "input, select")) {
      if (f.tagName === "INPUT" && (typeOf(f) === "hidden" || f.readOnly)) continue;
      const r = cardKindOf(f);
      if (r && shown(f)) found.push([f, r]);
    }
    const keep = NS.cardFieldsKept(found.map(([, r]) => r), found.map(([f]) => f.form || null));
    const out = new Map();
    found.forEach(([f, r], k) => { if (keep[k]) out.set(f, r.kind); });
    return out;
  }
  function cardIconFields(cards) {
    const out = [];
    for (const [f, kind] of cards) {
      if (out.length >= MAX_CARD_ICONS) break;
      if (f.tagName === "INPUT" && !f.readOnly && shown(f, kind === "number" ? MIN_W : CARD_MIN_W, MIN_H)) out.push(f);
    }
    return out;
  }
  // Fills the anchor's form when it holds other card fields, else every card field of this frame
  // (formless checkouts). The first field of each kind wins. Returns how many fields were set.
  function fillCardFields(anchor, card) {
    const all = detectCards();
    const inForm = anchor.form ? Array.from(all.keys()).filter((f) => f.form === anchor.form) : [];
    const scope = inForm.length > 1 ? inForm : Array.from(all.keys());
    const done = new Set();
    let n = 0;
    for (const f of scope) {
      const kind = all.get(f);
      if (done.has(kind)) continue;
      const v = NS.cardFieldValue(kind, card, {
        tag: f.tagName, maxLength: f.maxLength, placeholder: attr(f, "placeholder"),
        options: f.tagName === "SELECT" ? Array.from(f.options).map((o) => ({ value: o.value, text: o.text })) : null,
      });
      if (v === null) continue;
      setValue(f, v);
      done.add(kind);
      n++;
    }
    if (n && anchor.isConnected) focusQuietly(anchor, { preventScroll: true });
    return n;
  }
  async function doCardFill(field) {
    if (filling) return;
    filling = true;
    hideSuggest();
    setState(field, "waiting", "Approve in Notiq");
    const res = await send({ type: "fillCard" });
    filling = false;
    const card = res && res.ok && res.host === topHost() && res.card && typeof res.card.number === "string" ? res.card : null;
    if (card && field.isConnected) {
      const n = fillCardFields(field, card);
      setState(field, n ? "done" : "error", n ? "Card filled" : TEXT.no_card_fields);
    } else {
      setState(field, "error", res.ok ? GENERIC : errText(res.error));
    }
  }

  // ---------- identities: address / contact forms (only after a trusted click or a menu choice) ----------
  // Fields are classified by NotiqIdentity.identityFieldKind (identity.js): autocomplete tokens first (name,
  // given-name / family-name, email, tel, address-line1/2, street-address, address-level1/2, postal-code,
  // country / country-name), then label / name / id / placeholder hints (incl. "PIN code", "Mobile",
  // "Flat, House no."). A form gets icons only when it looks like an address or contact form
  // (NotiqIdentity.isIdentityForm), has no visible password field, and the field isn't a login or card field.
  // Without a <form>, only the block around a visible password field is left out; an address split over
  // neighbouring forms counts as one form (detectIdentities).
  // Clicking the icon lists the identity titles (no values) when Notiq is unlocked, else goes straight to Notiq,
  // which always asks the user to pick an identity and shows the site. Hidden, read-only and disabled fields
  // are never filled; the identity is kept in local variables for the fill only.
  const NI = globalThis.NotiqIdentity; // identity.js, loaded before this file
  const IDENTITY_TEXT = {
    no_identity: "No saved identity in your vault. Add one in Notiq (New > Identity).",
    no_identity_fields: "Couldn't find address or contact fields here.",
    unknown_op: "Update Notiq to use this.",
  };
  const identityErr = (code) =>
    (typeof code === "string" && Object.prototype.hasOwnProperty.call(IDENTITY_TEXT, code) ? IDENTITY_TEXT[code] : errText(code));
  const MAX_IDENTITY_ICONS = 12; // per form
  let identityFields = new Map(); // icon field -> kind, refreshed by scan()

  function identityKindOf(f) {
    if (!NI || !f || (f.tagName !== "INPUT" && f.tagName !== "SELECT" && f.tagName !== "TEXTAREA")) return null;
    return NI.identityFieldKind({
      tag: f.tagName, type: f.tagName === "INPUT" ? typeOf(f) : "", autocomplete: attr(f, "autocomplete"),
      name: f.name, id: f.id, placeholder: attr(f, "placeholder"), label: labelOf(f),
    });
  }
  // The visible, editable identity fields in `scope`, in page order: [[field, { kind, tagged }]].
  function identityFieldsIn(scope) {
    const out = [];
    for (const f of deepAll(scope || document, "input, select, textarea")) {
      if ((f.tagName === "INPUT" && typeOf(f) === "hidden") || f.readOnly || f.disabled || cardFields.has(f)) continue;
      const r = identityKindOf(f);
      if (r && shown(f)) out.push([f, r]);
    }
    return out;
  }
  // A visible password field in the form, or (no form) in the part of the page around the field (areaOf: the
  // closest ancestor with a button). A formless sign-up next to an address block only rules out its own fields.
  const visiblePasswordIn = (scope) => inputsIn(scope).some((i) => isPassword(i) && shown(i));
  const passwordNear = (f) => visiblePasswordIn(f.form || areaOf(f));
  // Address blocks split over several <form>s (or forms plus formless fields): field -> { area, forms, fields },
  // the fields that belong together, refreshed by scan(). Single forms / formless pages are not listed here.
  let identitySplit = new Map();
  const SPLIT_LEVELS = 4;
  // Icon fields of the page's address / contact forms. `loginFields`: the login fields detect() found.
  function detectIdentities(loginFields) {
    identitySplit = new Map();
    if (!NI) return new Map();
    const groups = new Map();
    const pwOnPage = anyVisiblePassword();
    for (const [f, r] of identityFieldsIn(document)) {
      if (loginFields.has(f)) continue;
      if (!f.form && pwOnPage && passwordNear(f)) continue; // a formless sign-up / login block
      const key = f.form || document;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push([f, r]);
    }
    const out = new Map();
    const addIcons = (list, split) => {
      let n = 0;
      for (const [f, r] of list) {
        if (n >= MAX_IDENTITY_ICONS) break;
        if (f.tagName !== "SELECT" && usable(f)) { out.set(f, r.kind); n++; if (split) identitySplit.set(f, split); }
      }
    };
    // Groups that don't make an address form alone: one unit per form, one per formless field.
    const units = [];
    for (const [key, list] of groups) {
      if (key !== document && visiblePasswordIn(key)) continue; // a sign-up / login form
      if (NI.isIdentityForm(list.map(([, r]) => r))) { addIcons(list, null); continue; }
      if (key === document) for (const it of list) units.push({ node: it[0], form: null, list: [it] });
      else units.push({ node: key, form: key, list });
    }
    // Split forms: units under one close common ancestor (at most SPLIT_LEVELS up, never <body>) that together
    // make an address form get icons, and fill together.
    const taken = new Set();
    for (const u of units) {
      if (taken.has(u) || units.length < 2) continue;
      let n = FK.parentAcross(u.node);
      for (let i = 0; n && n.nodeType === 1 && i < SPLIT_LEVELS; i++, n = FK.parentAcross(n)) {
        if (n === document.body || n === document.documentElement) break;
        const area = n;
        const members = units.filter((v) => !taken.has(v) && holds(area, v.node));
        if (members.length < 2) continue;
        const list = members.flatMap((v) => v.list);
        if (!NI.isIdentityForm(list.map(([, r]) => r))) continue;
        for (const v of members) taken.add(v);
        addIcons(list, {
          area, forms: new Set(members.map((v) => v.form).filter(Boolean)),
          fields: new Set(members.filter((v) => !v.form).map((v) => v.node)),
        });
        break;
      }
    }
    return out;
  }

  // Where an identity goes: the anchor's form; for formless pages the closest ancestor with two or more
  // identity fields, else the page.
  function identityScope(anchor) {
    const split = identitySplit.get(anchor);
    if (split && split.area.isConnected) return split.area;
    if (anchor.form) return anchor.form;
    let n = FK.parentAcross(anchor);
    for (let i = 0; n && i < 8; i++, n = FK.parentAcross(n)) {
      if (n.nodeType === 1 && identityFieldsIn(n).length >= 2) return n;
    }
    return document;
  }
  const identityValue = (f, kind, id) => NI.identityFieldValue(kind, id, {
    tag: f.tagName, type: f.tagName === "INPUT" ? typeOf(f) : "", maxLength: f.maxLength, autocomplete: attr(f, "autocomplete"),
    options: f.tagName === "SELECT" ? Array.from(f.options).map((o) => ({ value: o.value, text: o.text })) : null,
  });
  const SECTION_TOKEN = /^(section-.+|shipping|billing)$/;
  // Fills one form's identity fields (the first field of each kind; the country first, since forms often reload
  // their state list when it changes). Returns how many fields were set.
  function fillIdentityFields(anchor, id) {
    const scope = identityScope(anchor);
    let list = identityFieldsIn(scope);
    const split = identitySplit.get(anchor);
    if (split && scope === split.area) {
      // A split address block: only its own forms and formless fields (never a login form beside it).
      list = list.filter(([f]) => f === anchor || (f.form ? split.forms.has(f.form) : split.fields.has(f)));
    } else if (scope !== anchor.form) {
      // A wider scope than the anchor's form: leave out other forms' and formless blocks' sign-up / login fields.
      list = list.filter(([f]) => f === anchor || !passwordNear(f));
    }
    // An address search box ("Search for your address") only gets line 1 when there is no real line-1 field.
    if (list.some(([, r]) => !r.lookup && (r.kind === "address1" || r.kind === "street"))) {
      list = list.filter(([, r]) => !r.lookup);
    }
    // Shipping and billing addresses in one form: stay in the section the anchor names, if any.
    const section = acOf(anchor).filter((t) => SECTION_TOKEN.test(t));
    if (section.length) {
      const same = list.filter(([f]) => section.every((t) => acOf(f).includes(t)));
      if (same.length) list = same;
    }
    const kinds = NI.resolveKinds(list.map(([, r]) => r.kind));
    const rank = (i) => (kinds[i] === "country" ? 0 : 1);
    const order = list.map((_, i) => i).sort((a, b) => rank(a) - rank(b));
    const done = new Set();
    const stateLater = [];
    let n = 0;
    for (const i of order) {
      const f = list[i][0], kind = kinds[i];
      if (done.has(kind)) continue;
      const v = identityValue(f, kind, id);
      if (v === null) { if (kind === "state" && f.tagName === "SELECT") stateLater.push(f); continue; }
      setValue(f, v);
      done.add(kind);
      n++;
    }
    if (stateLater.length && !done.has("state")) {
      setTimeout(() => {
        for (const f of stateLater) {
          if (done.has("state") || !f.isConnected || !shown(f)) continue;
          const v = identityValue(f, "state", id);
          if (v !== null) { setValue(f, v); done.add("state"); }
        }
      }, 400);
    }
    if (n && anchor.isConnected) focusQuietly(anchor, { preventScroll: true });
    return n;
  }

  async function doIdentityFill(field, account) {
    if (filling || !NI) return;
    filling = true;
    hideSuggest();
    setState(field, "waiting", "Approve in Notiq");
    const res = await send(account ? { type: "fillIdentity", account } : { type: "fillIdentity" });
    filling = false;
    const id = res && res.ok && res.host === topHost() && res.identity && typeof res.identity === "object"
      ? NI.validIdentityReply({ ...res.identity, ok: true }) : null;
    if (id && field.isConnected) {
      const n = fillIdentityFields(field, id);
      setState(field, n ? "done" : "error", n ? "Filled" : IDENTITY_TEXT.no_identity_fields);
    } else {
      setState(field, "error", res && res.ok ? GENERIC : identityErr(res && res.error));
    }
  }

  // The in-page chooser: the identity titles when Notiq is unlocked; otherwise (locked, closed, an older
  // Notiq, no identities) Notiq itself asks, unlocking first if needed.
  let identityListing = false;
  async function openIdentityChooser(field) {
    if (filling || identityListing || !NI) return;
    identityListing = true;
    const res = await send({ type: "identities" });
    identityListing = false;
    if (!field.isConnected || filling) return;
    const list = res && res.ok ? NI.validIdentityList(res) : null;
    if (!list || !list.length) { await doIdentityFill(field); return; }
    openMenu(field, "Choose an identity", (node) => {
      for (const c of list) {
        node.appendChild(menuItem(c.title, "Asks Notiq for approval", () => { closeMenu(false); doIdentityFill(field, c.account); }));
      }
      node.appendChild(menuItem("Choose in Notiq…", null, () => { closeMenu(false); doIdentityFill(field); }));
    });
  }

  // ---------- right-click menu: Notiq > Fill login · Fill 2FA code · Fill card · Fill address / identity · Generate password ----------
  // The background sends the choice to the frame the menu was opened in (only frames that pass the same-site
  // check run this script). It acts on the editable field the page's context menu was opened on (a trusted
  // event, at most 2 minutes ago), else the focused one, with the same paths as the icons.
  const MENU_TTL = 2 * 60 * 1000;
  const MENU_INPUT_TYPES = ["", "text", "email", "tel", "password", "number", "search", "url"];
  let menuTarget = null; // { field, at }
  const menuIcons = new Set(); // fields that got a temporary icon to show a menu action's progress
  const editableField = (t) => !!t && !t.readOnly && !t.disabled &&
    ((t.tagName === "INPUT" && MENU_INPUT_TYPES.includes(typeOf(t))) || t.tagName === "TEXTAREA");

  function onContextMenu(e) {
    if (e.isTrusted !== true) return;
    const t = realTarget(e);
    if (!editableField(t)) { menuTarget = null; return; }
    menuTarget = { field: t, at: Date.now() };
    send({ type: "menuOpening" }); // lets the background load the identity titles for the menu
  }
  function menuField() {
    const m = menuTarget, now = Date.now();
    if (m && m.field.isConnected && now - m.at < MENU_TTL && now >= m.at && editableField(m.field)) return m.field;
    const a = activeField();
    return editableField(a) ? a : null;
  }
  // The menu works on any editable field; one without an icon gets one while the request runs.
  function withIcon(field) {
    if (icons.has(field)) return;
    menuIcons.add(field);
    addIcon(field);
    schedulePosition();
  }
  function menuDone(field) {
    if (!menuIcons.has(field)) return;
    setTimeout(() => { menuIcons.delete(field); wakeScans(); }, 5500); // the next scan drops the icon
  }
  function onMenuFill(msg) {
    const field = menuField();
    if (!field || filling) return;
    hideSuggest();
    nudgeTheme();
    closeMenu(false);
    const input = field.tagName === "INPUT";
    const run = (p) => Promise.resolve(p).catch(() => {}).finally(() => menuDone(field));
    switch (msg.action) {
      case "login":
        if (!input) return;
        withIcon(field);
        run(doFill(field, field));
        return;
      case "code": {
        if (!input) return;
        const boxes = otpBoxes();
        const target = boxes && boxes.includes(field) && codeFields.has(boxes[0]) ? boxes[0] : field;
        withIcon(target);
        Promise.resolve(doCodeFill(target)).catch(() => {}).finally(() => menuDone(target));
        return;
      }
      case "card":
        // Same path as a card icon; Notiq is only asked when this frame shows card fields (detectCards: visible,
        // editable, never hidden ones), so a stray "Fill card" never opens an approval for nothing.
        if (!input) return;
        withIcon(field);
        if (!detectCards().size) { setState(field, "error", TEXT.no_card_fields); menuDone(field); return; }
        run(doCardFill(field));
        return;
      case "identity":
        withIcon(field);
        run(doIdentityFill(field, typeof msg.account === "string" && msg.account ? msg.account : undefined));
        return;
      case "chooseIdentity":
        withIcon(field);
        run(openIdentityChooser(field));
        return;
      case "generate": {
        if (!input) return;
        const info = newPasswordInfo(field);
        openMenu(field, "Notiq password options", () => {});
        generateInto(field, info ? info.targets : [field]);
        return;
      }
    }
  }
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!sender || sender.id !== chrome.runtime.id || sender.tab) return false;
    if (msg && msg.type === "menuFill" && typeof msg.action === "string") onMenuFill(msg);
    return false;
  });
  document.addEventListener("contextmenu", onContextMenu, true);

  // ---------- multi-step logins (username page, then password page) ----------
  // On a username-only page the approved fill puts in just the username and the
  // background keeps the password (memory only, this tab + site, 2 minutes, once).
  // When an empty login password field then shows up (SPA step or the next page on
  // the same site) we ask for it once and fill it. Never submits anything.
  function usernameOnlyPage(anchor) {
    if (isPassword(anchor) || !isTextual(anchor) || isOtp(anchor) || anyVisiblePassword()) return false;
    return !inputsIn(anchor.form || scopeOf(anchor)).some((i) => isPassword(i) && usable(i));
  }
  const stepAsked = new WeakSet(); // password fields we already asked about
  let stepBusy = false;
  function maybeStepFill() {
    if (stepBusy || filling) return;
    const pw = inputsIn(document).find((i) => isPassword(i) && !cardFields.has(i) && !stepAsked.has(i) && !i.value && usable(i) && !newPasswordInfo(i));
    if (!pw) return;
    stepAsked.add(pw);
    stepBusy = true;
    send({ type: "stepFill" }).then((res) => {
      stepBusy = false;
      if (!res || !res.ok || typeof res.password !== "string" || !res.password || res.host !== topHost()) return;
      if (!pw.isConnected || !usable(pw) || pw.value) return;
      const username = typeof res.username === "string" ? res.username : "";
      // A username field on this step that holds a different account: not ours to fill.
      const before = beforeIn(inputsIn(scopeOf(pw)), pw).filter((i) => isTextual(i) && !isOtp(i) && shown(i) && !i.readOnly);
      const user = before[before.length - 1] || null;
      if (user && user.value && user.value.trim().toLowerCase() !== username.trim().toLowerCase()) return;
      const n = fillFields(pw, {
        username: user && !user.value ? username : "", password: res.password, code: "",
        fields: NS.validCustomFields(res.fields), host: res.host,
      });
      if (n) {
        filled = { username, password: res.password };
        if (icons.has(pw)) setState(pw, "done", "Filled");
      }
    });
  }

  // ---------- capture of submitted logins ----------
  const clean = (s, max) => String(s || "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  const cleanUrl = () => clean(location.origin + location.pathname, 2048);

  function rememberUser(value) {
    const v = clean(value, MAX_USER);
    if (v) lastUser = { host: pageHost(), value: v, at: Date.now() };
  }
  function recentUser() {
    return lastUser && lastUser.host === pageHost() && Date.now() - lastUser.at < USER_TTL ? lastUser.value : "";
  }
  function pickPassword(pws) {
    const fresh = pws.filter((i) => acOf(i).includes("new-password"));
    if (fresh.length) return fresh[0];
    if (pws.length >= 3) return pws[1];                     // current, new, confirm
    if (pws.length === 2) return pws[0].value === pws[1].value ? pws[0] : pws[1]; // new+confirm / current+new
    return pws[0];
  }

  // Returns the payload it sent (for tests) or null when skipped.
  function capture(scope) {
    if (!settings.offerSave || !pageSecure()) return null;
    const host = pageHost();
    if (!host || settings.neverSave.includes(topHost())) return null;
    const ins = inputsIn(scope);
    const pws = ins.filter((i) => isPassword(i) && i.value && shown(i) && !cardKindOf(i)); // never offer a CVC as a login
    if (!pws.length) {
      const u = ins.find((i) => isUserLike(i) && i.value && shown(i));
      if (u) rememberUser(u.value);
      return null;
    }
    const pw = pickPassword(pws);
    const password = String(pw.value);
    if (!password || password.length > MAX_PW) return null;
    const before = beforeIn(ins, pws[0]).filter((i) => isTextual(i) && !isOtp(i) && i.value && shown(i));
    const hiddenUser = ins.find((i) => isInput(i) && acOf(i).includes("username") && i.value && !isPassword(i));
    // Change-password form (current + new [+ confirm]): the saved password is the new one, and the current one
    // (only sent to Notiq, to find the login to update) comes from the current-password field.
    const currentField = pws.find((i) => i !== pw && isCurrentPw(i)) ||
      (pws.length >= 3 && pws[0] !== pw ? pws[0] : null) ||
      (pws.length === 2 && pws[0] !== pw && pws[0].value !== pw.value ? pws[0] : null);
    const change = (!!currentField || ins.some((i) => isCurrentPw(i) && shown(i))) && !isCurrentPw(pw);
    const current = change && currentField && currentField.value && currentField.value !== password && currentField.value.length <= MAX_PW ? String(currentField.value) : "";
    // Such pages rarely show the username: the one remembered from the sign-in, or the one Notiq filled here.
    const signedIn = recentUser() || (change && filled && filled.username) || "";
    const username = clean((before.length && before[before.length - 1].value) || (hiddenUser && hiddenUser.value) || signedIn, MAX_USER);
    if (filled && password === filled.password && (!username || username === filled.username)) return null;
    const now = Date.now();
    if (lastSent && lastSent.password === password && lastSent.username === username && now - lastSent.at < DEDUPE_MS) return null;
    lastSent = { username, password, at: now };
    if (username) rememberUser(username);
    const payload = { host, url: cleanUrl(), username, password, title: clean(document.title, 80), change, ...(current ? { current } : {}) };
    send({ type: "capture", payload });
    // SPAs often don't navigate after login; look again once the form is gone.
    // (Frames: the background asks the top frame to look.)
    if (IS_TOP) {
      schedulePending(1500);
      setTimeout(() => schedulePending(0), 4500);
    }
    return payload;
  }

  const realTarget = (e) => (e.composedPath && e.composedPath()[0]) || e.target;
  function onSubmit(e) {
    if (e.isTrusted !== true) return;
    const form = e.target;
    if (form && form.tagName === "FORM") { capture(form); reuseCheckScope(form); }
  }
  function onKeydown(e) {
    if (e.isTrusted !== true) return;
    if (suggest) {
      const t = realTarget(e);
      const inField = t === suggest.field, inSuggest = t === shadowHost && root.activeElement === suggest.btn;
      if (e.key === "Escape" && (inField || inSuggest)) {
        e.preventDefault();
        e.stopPropagation();
        dismissSuggest(inSuggest);
        return;
      }
      if (e.key === "ArrowDown" && inField && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
        suggest.node.style.display !== "none") {
        e.preventDefault();
        e.stopPropagation();
        suggest.btn.focus({ preventScroll: true });
        return;
      }
    }
    if (menu && menu.auto && realTarget(e) === menu.field) {
      // The password card opened by itself: ArrowDown steps into it, Esc keeps it away.
      if (e.key === "ArrowDown" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        focusItem(menu.node, 0);
        return;
      }
      if (e.key === "Escape") dismissedFields.add(menu.field);
      if (e.key === "Tab" || e.key === "Enter") closeMenu(false);
    }
    if (e.key === "Escape" && menu) { closeMenu(true); return; }
    if (e.key === "Escape" && bar) { closeBar(true); return; }
    if (e.key === "Escape" && warn && realTarget(e) === shadowHost) { closeWarn(); return; }
    if (e.key !== "Enter") return;
    const t = realTarget(e);
    if (isPassword(t)) { capture(scopeOf(t)); reuseCheck(t); }
    else if (isUserLike(t) && t.value) rememberUser(t.value);
  }
  function nearbyPassword(node) {
    let n = node.parentElement;
    for (let i = 0; n && i < 5; i++, n = n.parentElement) {
      const pw = inputsIn(n).find((x) => isPassword(x) && x.value && shown(x));
      if (pw) return pw;
    }
    return null;
  }
  function onClick(e) {
    if (e.isTrusted !== true) return;
    const t = realTarget(e);
    // A click outside our UI closes the menu (not the click that focused the field and opened its card).
    if (menu && t !== shadowHost && !(menu.auto && t === menu.field)) closeMenu(false);
    if (suggest && t !== shadowHost && t !== suggest.field) hideSuggest();
    if (!t || !t.closest || t === shadowHost) return;
    const b = t.closest('button, input[type="submit"], input[type="image"], input[type="button"], [role="button"]');
    if (!b) return;
    const form = b.form || b.closest("form");
    const submitLike = (b.tagName === "BUTTON" && typeOf(b) === "submit") ||
      (isInput(b) && ["submit", "image"].includes(typeOf(b))) ||
      SUBMIT_TEXT.test(`${b.textContent || ""} ${b.value || ""} ${attr(b, "aria-label")}`);
    if (form) { if (submitLike) capture(form); return; }
    const pw = nearbyPassword(b);
    if (pw) capture(scopeOf(pw));
    else if (submitLike) {
      const u = inputsIn(document).find((i) => isUserLike(i) && i.value && shown(i));
      if (u) rememberUser(u.value);
    }
  }
  function onChange(e) {
    if (e.isTrusted !== true) return;
    const t = realTarget(e);
    if (isUserLike(t) && t.value) rememberUser(t.value);
  }

  // ---------- save bar ----------
  let bar = null, barIdle = 0, pendingTimer = 0;
  function schedulePending(delay) {
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(checkPending, delay);
  }
  async function checkPending() {
    if (!IS_TOP || bar || warn || !settings.offerSave || anyVisiblePassword()) return;
    const res = await send({ type: "pending" });
    const p = res && res.pending;
    if (!p || typeof p.host !== "string" || typeof p.username !== "string") return;
    if (bar || warn || !settings.offerSave || settings.neverSave.includes(p.host.toLowerCase()) || anyVisiblePassword()) return;
    // `kind` is Notiq's own answer (an exact copy already saved never gets here); older backgrounds send `change`.
    const update = NS.offerKind(p.kind, p.change) === "update";
    showBar({ host: clean(p.host, 253).toLowerCase(), username: clean(p.username, MAX_USER), change: update, locked: p.locked === true });
  }

  function armIdle() {
    clearTimeout(barIdle);
    barIdle = setTimeout(() => closeBar(true), BAR_IDLE);
  }
  function closeBar(dismiss) {
    if (!bar) return;
    clearTimeout(barIdle);
    const b = bar.node;
    bar = null;
    if (dismiss) send({ type: "dismiss" });
    b.classList.add("out");
    setTimeout(() => b.remove(), 200);
  }
  function showBar(p) {
    ensureRoot();
    const node = el("div", "nq-bar");
    node.setAttribute("role", "dialog");
    node.setAttribute("aria-live", "polite");
    node.setAttribute("aria-label", p.locked ? "Unlock Notiq to save this login" : p.change ? "Update password in Notiq" : "Save login to Notiq");
    const head = el("div", "nq-head");
    const logo = el("div", "nq-logo");
    logo.appendChild(svg("", KEY));
    const text = el("div", "nq-text");
    text.appendChild(el("div", "nq-title", p.locked ? "Unlock Notiq to save this login?" : p.change ? "Update password in Notiq?" : "Save login to Notiq?"));
    text.appendChild(el("div", "nq-sub", `${p.host} · ${p.username || "no username"}`));
    head.appendChild(logo);
    head.appendChild(text);
    const status = el("div", "nq-status");
    const statusText = el("span", "");
    const actions = el("div", "nq-actions");
    const mk = (label, cls, fn) => {
      const b = el("button", `nq-btn ${cls}`, label);
      b.type = "button";
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.isTrusted !== true) return;
        fn();
      });
      return b;
    };
    const setStatus = (kind, msg, spin) => {
      status.textContent = "";
      if (spin) status.appendChild(el("span", "nq-spin"));
      statusText.textContent = msg;
      status.appendChild(statusText);
      status.className = `nq-status show ${kind}`;
    };
    const setActions = (...btns) => { actions.textContent = ""; for (const b of btns) actions.appendChild(b); };
    let saving = false;
    const doSave = async () => {
      if (saving) return;
      saving = true;
      clearTimeout(barIdle);
      setActions();
      setStatus("", "Waiting for approval in Notiq…", true);
      const res = await send({ type: "save" });
      saving = false;
      if (!bar || bar.node !== node) return;
      if (res.ok) {
        setStatus("ok", SAVE_TEXT[res.status] || SAVE_TEXT.saved, false);
        setTimeout(() => { if (bar && bar.node === node) closeBar(false); }, 2500);
        return;
      }
      setStatus("err", errText(res.error), false);
      const close = mk("Close", "", () => closeBar(true));
      if (RETRYABLE.has(res.error)) setActions(mk("Try again", "nq-primary", doSave), close);
      else setActions(close);
      armIdle();
    };
    // The vault is locked: unlock first (Notiq's own window), then the same card offers Save or Update.
    const doUnlock = async () => {
      if (saving) return;
      saving = true;
      clearTimeout(barIdle);
      setActions();
      setStatus("", "Waiting for you to unlock Notiq…", true);
      const res = await send({ type: "unlockSave" });
      saving = false;
      if (!bar || bar.node !== node) return;
      if (res.ok) {
        closeBar(false);
        if (res.kind !== "none") showBar({ host: p.host, username: p.username, change: res.kind === "update", locked: false });
        return;
      }
      setStatus("err", errText(res.error), false);
      const close = mk("Close", "", () => closeBar(true));
      if (RETRYABLE.has(res.error)) setActions(mk("Try again", "nq-primary", doUnlock), close);
      else setActions(close);
      armIdle();
    };
    setActions(
      p.locked ? mk("Unlock & save", "nq-primary", doUnlock) : mk(p.change ? "Update" : "Save", "nq-primary", doSave),
      mk("Not now", "", () => closeBar(true)),
      mk("Never for this site", "nq-quiet", () => { send({ type: "never" }); closeBar(false); }),
    );
    node.appendChild(head);
    node.appendChild(status);
    node.appendChild(actions);
    for (const ev of ["pointermove", "focusin", "keydown"]) node.addEventListener(ev, () => { if (!saving) armIdle(); });
    layer.appendChild(node);
    bar = { node };
    positionSuggest(); // never sits under the card
    nudgeTheme();
    armIdle();
  }

  // Alt+Shift+L on a site where Notiq is hidden: the focused login (or 2FA code) field, else the first one,
  // gets a temporary icon for the request's progress, as for a right-click menu action.
  function shortcutOnHiddenSite() {
    if (filling) return;
    const logins = Array.from(detect());
    const codes = Array.from(detectCodeFields().keys());
    const active = activeField();
    const field = logins.includes(active) || codes.includes(active) ? active
      : logins.find((f) => f.isConnected && shown(f)) || codes.find((f) => f.isConnected && shown(f));
    if (!field || !(active === field || document.hasFocus())) return;
    hideSuggest();
    nudgeTheme();
    closeMenu(false);
    withIcon(field);
    const info = codes.includes(field) ? null : newPasswordInfo(field);
    const run = codes.includes(field) ? doCodeFill(field) : info ? openNewPasswordMenu(field, info) : doFill(field, field);
    Promise.resolve(run).catch(() => {}).finally(() => menuDone(field));
  }

  // ---------- password-reuse / phishing warning ----------
  // When the user leaves a password field they typed into (blur), or submits its form, and the password has
  // 8+ characters: the background hands out this app run's salt, the tag HMAC-SHA256(salt, password) cut to 16
  // bytes is computed HERE (NotiqFill.reuseTag, WebCrypto), and only the tag goes to the background and Notiq.
  // The password never leaves this content script. Notiq compares it with the unlocked vault's logins and
  // answers with only the site of a login saved for ANOTHER site, or nothing (locked vault, no match, same
  // site, "other sites" of that login). Each tag is checked once per page; nothing is asked on page load, for
  // a password Notiq itself just filled here, or on a site the user trusted from this card.
  const typedPasswords = new WeakSet(); // password fields that got trusted input
  const reuseSeen = new Set();          // salt:tag already checked on this page
  let reuseBusy = false, warn = null;
  function reuseCandidate(field) {
    if (!isPassword(field) || !typedPasswords.has(field) || !field.isConnected || cardKindOf(field)) return null;
    const pw = String(field.value || "");
    if (!FK.reuseEligible(pw) || (filled && pw === filled.password)) return null;
    if (settings.reuseTrusted.includes(topHost())) return null;
    return pw;
  }
  async function reuseCheck(field) {
    if (reuseBusy || reuseCandidate(field) === null) return;
    reuseBusy = true;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const s = await send({ type: "reuseSalt" });
        if (!s || s.ok !== true || typeof s.salt !== "string") return;
        const pw = reuseCandidate(field); // read again: the value may have changed while we waited
        if (pw === null) return;
        let tag = null;
        try { tag = await FK.reuseTag(globalThis.crypto && globalThis.crypto.subtle, s.salt, pw); } catch { tag = null; }
        if (!tag) return;
        const key = `${s.salt}:${tag}`;
        if (reuseSeen.has(key)) return;
        const r = await send({ type: "reuseCheck", salt: s.salt, tag });
        if (r && r.error === "stale_salt") continue; // Notiq restarted meanwhile: once more with the new salt
        if (r && r.ok === true) reuseSeen.add(key);
        if (r && r.ok === true && typeof r.site === "string" && r.site && !sameSite(topHost(), r.site) &&
          !settings.reuseTrusted.includes(topHost())) showWarn(clean(r.site, 253).toLowerCase());
        return;
      }
    } finally {
      reuseBusy = false;
    }
  }
  function reuseCheckScope(scope) {
    for (const i of inputsIn(scope)) if (isPassword(i) && typedPasswords.has(i) && i.value) { reuseCheck(i); return; }
  }

  function closeWarn() {
    if (!warn) return;
    const w = warn.node;
    warn = null;
    w.classList.add("out");
    setTimeout(() => w.remove(), 200);
  }
  function showWarn(site) {
    if (warn) return;
    ensureRoot();
    if (bar) closeBar(false); // no save offer next to a "check the address" warning
    const host = topHost();
    const node = el("div", "nq-bar nq-warn");
    node.setAttribute("role", "alertdialog");
    node.setAttribute("aria-live", "assertive");
    node.setAttribute("aria-label", "Notiq: password for another site");
    const head = el("div", "nq-head");
    const logo = el("div", "nq-logo");
    logo.appendChild(svg("", ["M12 3l9.5 17h-19z", "M12 10v4", "M12 17v.5"]));
    const text = el("div", "nq-text");
    text.appendChild(el("div", "nq-title", "Password for another site"));
    head.appendChild(logo);
    head.appendChild(text);
    const body = el("div", "nq-body");
    body.appendChild(document.createTextNode("This is your password for "));
    body.appendChild(el("b", "", site));
    body.appendChild(document.createTextNode(". This site is "));
    body.appendChild(el("b", "", host));
    body.appendChild(document.createTextNode(". Check the address before you continue."));
    const actions = el("div", "nq-actions");
    const mk = (label, cls, fn) => {
      const b = el("button", `nq-btn ${cls}`, label);
      b.type = "button";
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.isTrusted !== true) return;
        fn();
      });
      return b;
    };
    actions.appendChild(mk("Leave this site", "nq-danger", () => { send({ type: "reuseLeave" }); closeWarn(); }));
    actions.appendChild(mk("It's OK, I trust this site", "nq-quiet", () => { send({ type: "reuseTrust" }); closeWarn(); }));
    node.appendChild(head);
    node.appendChild(body);
    node.appendChild(actions);
    layer.appendChild(node);
    warn = { node };
    hideSuggest();
    nudgeTheme();
  }
  function onFocusOut(e) {
    if (e.isTrusted !== true) return;
    const t = realTarget(e);
    if (isPassword(t)) reuseCheck(t);
  }

  // ---------- messages from the extension (never from the page) ----------
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!sender || sender.id !== chrome.runtime.id || sender.tab) return false;
    if (msg && msg.type === "filled" && msg.host === topHost() && typeof msg.password === "string") {
      filled = { username: typeof msg.username === "string" ? msg.username : "", password: msg.password };
    }
    // A same-site frame captured a login; the offer card lives in the top frame.
    if (msg && msg.type === "checkPending" && IS_TOP) schedulePending(1200);
    // Alt+Shift+L (background): same as clicking the icon of the focused login field, else the first visible one.
    if (msg && msg.type === "fillShortcut") {
      if (!iconsOn()) { if (siteHidden()) shortcutOnHiddenSite(); return false; }
      const active = activeField();
      const field = icons.has(active) ? active : [...icons.keys()].find((f) => f.isConnected && shown(f));
      if (field && (active === field || document.hasFocus())) onIconClick(field);
    }
    return false;
  });

  // ---------- settings ----------
  function applySettings(s) {
    if ("offerSave" in s) settings.offerSave = s.offerSave !== false;
    if ("showIcon" in s) settings.showIcon = s.showIcon !== false;
    if ("suggestOnFocus" in s) settings.suggestOnFocus = s.suggestOnFocus === true;
    if ("theme" in s) { cachedTheme = NS.validateTheme(s.theme); applyThemeNow(); }
    if ("neverSave" in s) {
      settings.neverSave = Array.isArray(s.neverSave)
        ? s.neverSave.filter((h) => typeof h === "string").map((h) => h.toLowerCase()).slice(0, 1000)
        : [];
    }
    for (const k of ["hiddenSites", "reuseTrusted"]) {
      if (k in s) settings[k] = NS.hostList(s[k]);
    }
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.genOptions) {
      genOptions = GEN.sanitize(changes.genOptions.newValue);
      if (Object.keys(changes).length === 1) return; // nothing on the page changes
    }
    const s = {};
    for (const k of ["offerSave", "showIcon", "suggestOnFocus", "neverSave", "hiddenSites", "reuseTrusted", "theme"]) if (changes[k]) s[k] = changes[k].newValue;
    applySettings(s);
    scan();
    if (!iconsOn() && !(menu && menuIcons.has(menu.field))) closeMenu(false);
    if (!iconsOn() || !settings.suggestOnFocus) hideSuggest();
    if (warn && settings.reuseTrusted.includes(topHost())) closeWarn();
    if (bar && !settings.offerSave) closeBar(false);
  });

  // ---------- wiring ----------
  // Scans are coalesced and run when the page is idle (requestIdleCallback, else a
  // timeout), at most one every 250 ms. A page that keeps changing but shows no login,
  // card or code field backs off: after 6 empty scans mutations wait 1.5 s, after 15
  // they wait 5 s, and after 30 they wait 15 s (never stopping: checkout steps and 2FA
  // fields that a single-page app adds late are still found). Focusing an input or a
  // URL change (SPA route) scans at once. The observer
  // ignores class / style changes (most of a busy page's churn); a form revealed that
  // way is found on the first focus into it.
  const SCAN_GAP = 250, EMPTY_SLOW = 6, EMPTY_SLOWER = 15, EMPTY_STOP = 30;
  const idle = typeof requestIdleCallback === "function"
    ? (fn) => requestIdleCallback(fn, { timeout: 600 })
    : (fn) => setTimeout(fn, 0);
  let scanTimer = 0, scanDue = 0, emptyScans = 0, lastHref = location.href;
  const scanDelay = () => (emptyScans >= EMPTY_STOP ? 15000 : emptyScans >= EMPTY_SLOWER ? 5000
    : emptyScans >= EMPTY_SLOW ? 1500 : SCAN_GAP);
  function scheduleScan(delay = scanDelay()) {
    const due = Date.now() + delay;
    if (scanTimer) {
      if (due >= scanDue) return; // one is already coming soon enough
      clearTimeout(scanTimer);
    }
    scanDue = due;
    scanTimer = setTimeout(() => idle(() => { scanTimer = 0; scan(); }), delay);
  }
  function wakeScans() {
    emptyScans = 0;
    scheduleScan(SCAN_GAP);
  }
  function noteScanResult(found) {
    emptyScans = found ? 0 : Math.min(emptyScans + 1, EMPTY_STOP);
  }
  function onUrlMaybeChanged() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    wakeScans();
    schedulePending(800);
  }
  const MO_OPTS = { childList: true, subtree: true, attributes: true,
    attributeFilter: ["type", "hidden", "disabled", "aria-hidden"] };
  const mo = new MutationObserver((muts) => {
    if (shadowHost && muts.every((m) => m.target === shadowHost ||
      (m.type === "childList" && [...m.addedNodes, ...m.removedNodes].every((n) => n === shadowHost)))) return;
    onUrlMaybeChanged();
    scheduleScan();
  });
  mo.observe(document.documentElement, MO_OPTS);

  document.addEventListener("submit", onSubmit, true);
  document.addEventListener("keydown", onKeydown, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("change", onChange, true);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("input", onInput, true);
  document.addEventListener("focusout", onFocusOut, true);
  window.addEventListener("blur", () => hideSuggest());
  window.addEventListener("scroll", schedulePosition, { capture: true, passive: true });
  window.addEventListener("resize", schedulePosition, { passive: true });
  // Fields that move without changing size (sliding cards, fonts or images arriving).
  for (const type of ["transitionend", "animationend", "load"]) document.addEventListener(type, schedulePosition, { capture: true, passive: true });
  document.addEventListener("focusout", schedulePosition, true);
  window.addEventListener("popstate", onUrlMaybeChanged);
  if (window.navigation && typeof window.navigation.addEventListener === "function") {
    window.navigation.addEventListener("navigatesuccess", onUrlMaybeChanged);
  }

  chrome.storage.local.get({ offerSave: true, showIcon: true, suggestOnFocus: false, neverSave: [], hiddenSites: [], reuseTrusted: [], theme: null, genOptions: null }, (s) => {
    genOptions = GEN.sanitize(s && s.genOptions);
    applySettings(s || {});
    scan();
    schedulePending(300);
  });
  } // main
})();
