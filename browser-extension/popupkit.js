// Notiq Autofill — pure helpers for the toolbar popup's site logins list (0.9.0). Loaded by popup.html
// before popup.js; unit-tested in test/popupkit.test.mjs. No DOM, no chrome.* here.
//
// The list holds titles and usernames of the logins that match the CURRENT tab's site only (the app never
// sends the whole vault, and never a secret). Copies are done by the Notiq app itself; the popup only hears
// "copied" back, so no password or code ever passes through the extension.
(function (g) {
  "use strict";
  if (g.NotiqPopup) return;

  const MAX = { accounts: 50, account: 256, title: 200, username: 512, query: 200 };
  const COPY_WHAT = Object.freeze(["username", "password", "code"]);
  const clean = (s, max) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);

  // The background's (already re-validated) list: [{ account, title, username, totp }], or null when malformed.
  function validAccounts(list) {
    if (!Array.isArray(list) || list.length > MAX.accounts) return null;
    const out = [];
    const seen = new Set();
    for (const a of list) {
      if (!a || typeof a !== "object" || Array.isArray(a)) return null;
      if (typeof a.account !== "string" || typeof a.title !== "string" || typeof a.username !== "string") return null;
      if (!a.account || a.account.length > MAX.account || a.title.length > MAX.title || a.username.length > MAX.username) return null;
      if (seen.has(a.account)) continue;
      seen.add(a.account);
      out.push({ account: a.account, title: clean(a.title, MAX.title), username: clean(a.username, MAX.username), totp: a.totp === true });
    }
    return out;
  }

  // Case-insensitive filter over title + username; every space-separated word must match.
  function filterAccounts(list, query) {
    const words = (typeof query === "string" ? query.slice(0, MAX.query) : "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return list.slice();
    return list.filter((a) => {
      const hay = `${a.title} ${a.username}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }

  // What a row shows: the title (else the username, else "Login") and, under it, the username.
  function rowText(a) {
    const title = a.title || a.username || "Login";
    return { title, sub: a.title ? a.username || "no username" : "" };
  }

  const WHAT_TITLE = Object.freeze({ username: "Username", password: "Password", code: "2FA code" });

  // Accessible names for a row's controls.
  function labels(a) {
    const name = rowText(a).title;
    const who = a.title && a.username ? `${name} (${a.username})` : name;
    return {
      fill: `Fill ${who}`,
      username: `Copy username of ${name}`,
      password: `Copy password of ${name}`,
      code: a.totp ? `Copy 2FA code of ${name}` : `No 2FA code saved for ${name}`,
      open: `Open ${name} in Notiq`,
    };
  }

  function formatDelay(s) {
    return s < 60 ? `${s} s` : s % 60 === 0 ? `${s / 60} min` : `${Math.round(s / 6) / 10} min`;
  }

  // Message after a copy the app confirmed. `clearAfter`: seconds (0 = never).
  function copiedText(what, clearAfter) {
    const t = WHAT_TITLE[what] || "Value";
    const s = Number.isInteger(clearAfter) && clearAfter > 0 && clearAfter <= 3600 ? clearAfter : 0;
    return s ? `${t} copied by Notiq. Clears in ${formatDelay(s)}.` : `${t} copied by Notiq.`;
  }

  // The site list's state line, from the background's { error } (or an empty list).
  const LIST_TEXT = Object.freeze({
    empty: "No saved logins for this site.",
    locked: "Unlock Notiq to see your logins for this site.",
    app_not_running: "Open Notiq to see your logins for this site.",
    no_host: "Open Notiq to see your logins for this site.",
    unknown_op: "Update Notiq to see your logins for this site here.",
    extension_outdated: "Update the extension to see your logins for this site.",
    not_https: "Logins are listed on secure (https) pages only.",
    bad_url: "Logins are listed on web pages only.",
    no_tab: "Logins are listed on web pages only.",
  });
  function listText(error) {
    return Object.prototype.hasOwnProperty.call(LIST_TEXT, error) ? LIST_TEXT[error] : "Couldn't load your logins for this site.";
  }

  // Errors of a row action (fill, copy, open).
  const ACTION_TEXT = Object.freeze({
    unknown_op: "Update Notiq to use this.",
    app_not_running: "Notiq isn't running. Open the app and try again.",
    no_host: "Notiq isn't running. Open the app and try again.",
    locked: "The vault is locked. Unlock it in Notiq, then try again.",
    denied: "You declined in Notiq.",
    timeout: "No answer from Notiq in time.",
    stale: "That login is no longer saved for this site. The list was refreshed.",
    no_code: "No 2FA code saved for this login.",
    empty: "Nothing saved to copy.",
    no_fields: "Couldn't find a login form on this page.",
    no_username: "This login has no username saved. Add it in Notiq.",
    not_https: "Autofill only works on secure (https) pages.",
    extension_outdated: "This version of Notiq needs a newer Notiq Autofill extension.",
    busy: "Notiq is busy with another request.",
  });
  function actionText(error) {
    return Object.prototype.hasOwnProperty.call(ACTION_TEXT, error) ? ACTION_TEXT[error] : "Something went wrong.";
  }

  // Arrow-key movement in a list of `n` rows: the next row index, or -1 to go back to the filter box.
  function nextRow(key, at, n) {
    if (!n) return -1;
    switch (key) {
      case "ArrowDown": return at < 0 ? 0 : Math.min(at + 1, n - 1);
      case "ArrowUp": return at <= 0 ? -1 : at - 1;
      case "Home": return 0;
      case "End": return n - 1;
      default: return at;
    }
  }

  // One letter for a row's avatar (drawn by CSS from a data attribute; never markup).
  function initial(a) {
    const name = a ? rowText(a).title : "";
    const m = /[\p{L}\p{N}]/u.exec(name);
    return m ? m[0].toLocaleUpperCase() : "?";
  }

  // The header's short connection line, from shared.js appStatus().state (+ whether the host is missing).
  const STATUS_LABEL = Object.freeze({
    unknown: "Checking Notiq…",
    on: "Unlocked",
    locked: "Vault locked",
    off: "Notiq not running",
    update_app: "Update Notiq",
    update_ext: "Update the extension",
  });
  function statusLabel(state, noHost) {
    if (state === "off" && noHost) return "Notiq not set up";
    return Object.prototype.hasOwnProperty.call(STATUS_LABEL, state) ? STATUS_LABEL[state] : STATUS_LABEL.off;
  }

  // What the main view shows instead of the site's logins, or null when the logins can be shown.
  // conn: appStatus state ("unknown" while checking); pageError: the active tab's error (not_https / bad_url
  // mean nothing can be filled here; anything else is ignored); detail: appStatus detail for the update states.
  // action: "retry" asks Notiq again (the same ping); "unlock" asks the app to open its unlock window; "" has no button.
  function mainPanel({ conn, pageError, noHost, detail } = {}) {
    if (pageError === "not_https") return { icon: "page", title: "Notiq can't fill this page",
      text: "Logins are filled and saved on secure (https) websites only.", action: "" };
    if (pageError === "bad_url") return { icon: "page", title: "Nothing to fill here",
      text: "Open a website to see and fill its logins.", action: "" };
    const d = typeof detail === "string" ? detail.slice(0, 400) : "";
    switch (conn) {
      case "on": case "unknown": case undefined: return null;
      case "locked": return { icon: "lock", title: "Your vault is locked",
        text: "Unlock it to see and fill your logins for this site. Notiq opens a small window for your master password.", action: "unlock", actionLabel: "Unlock" };
      case "update_app": return { icon: "update", title: "Update Notiq", text: d || "This extension needs a newer Notiq app.", action: "" };
      case "update_ext": return { icon: "update", title: "Update the extension", text: d || "This Notiq app needs a newer Notiq Autofill extension.", action: "" };
      default: return noHost
        ? { icon: "power", title: "Notiq isn't set up for this browser", text: "Start the Notiq app once, then restart the browser.", action: "retry", actionLabel: "Try again" }
        : { icon: "power", title: "Notiq isn't running", text: "Open the Notiq app on this computer, then try again.", action: "retry", actionLabel: "Try again" };
    }
  }

  // ---------- the Codes tab: the extension's own 2-step codes (sites with no saved login) ----------
  // Each is kept in the extension only as a sealed blob; the app opens it, makes the code and sends only that (with how
  // long it has left). The tab is off until the user turns it on. The vault's own logins are not listed here.
  const MAX_CODES = 100;
  const okStr = (v, n) => typeof v === "string" && v.length <= n;
  // The rows of a codes reply that are well formed (anything else is dropped); null when it isn't a list.
  function validCodes(list) {
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const c of list.slice(0, MAX_CODES)) {
      if (!c || typeof c !== "object") continue;
      if (!okStr(c.account, MAX.account) || !c.account || !okStr(c.title, MAX.title) || !okStr(c.username || "", MAX.username)) continue;
      if (typeof c.code !== "string" || !/^\d{6,8}$/.test(c.code)) continue;
      const period = Number.isInteger(c.period) && c.period >= 10 && c.period <= 300 ? c.period : 30;
      if (!Number.isInteger(c.remaining) || c.remaining < 0 || c.remaining > period) continue;
      const hosts = Array.isArray(c.hosts) ? c.hosts.filter((h) => okStr(h, 253) && h).slice(0, 5) : [];
      out.push({ account: c.account, title: c.title, username: c.username || "", hosts, code: c.code, remaining: c.remaining, period });
    }
    return out;
  }
  // "123456" → "123 456" (and 8 digits as "1234 5678"), easier to read off and type.
  function groupCode(code) {
    const s = String(code || "");
    const at = s.length === 8 ? 4 : Math.ceil(s.length / 2);
    return s.length >= 6 ? `${s.slice(0, at)} ${s.slice(at)}` : s;
  }
  // Is `host` (the page) one of the row's sites, or a subdomain of one?
  const onSite = (c, host) => !!host && c.hosts.some((h) => host === h || host.endsWith("." + h));
  // Rows matching `query` (title, username or site), the current site's first, then by title.
  function filterCodes(codes, query, host) {
    const q = String(query || "").trim().toLowerCase().slice(0, MAX.query);
    const hit = (c) => !q || c.title.toLowerCase().includes(q) || c.username.toLowerCase().includes(q) || c.hosts.some((h) => h.includes(q));
    return codes.filter(hit).map((c) => ({ ...c, here: onSite(c, host) }))
      .sort((a, b) => (b.here - a.here) || a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  }

  // ---------- the bottom tab bar (Logins / Codes / Generator / Settings) ----------
  const TABS = Object.freeze(["main", "codes", "gen", "settings"]);
  // Screens that slide in over a tab (with a back button) and the tab they belong to.
  const SUB_VIEWS = Object.freeze({ never: "settings", hidden: "settings", trusted: "settings" });
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // The tab that is selected while `view` shows ("main" for anything unknown).
  function tabOf(view) {
    if (TABS.includes(view)) return view;
    return own(SUB_VIEWS, view) ? SUB_VIEWS[view] : "main";
  }

  // Arrow keys on a horizontal tablist of `n` tabs (wrapping): the tab to move to, or -1 for keys it ignores.
  function nextTab(key, at, n) {
    if (!Number.isInteger(n) || n < 1 || !Number.isInteger(at) || at < 0 || at >= n) return -1;
    switch (key) {
      case "ArrowRight": return (at + 1) % n;
      case "ArrowLeft": return (at - 1 + n) % n;
      case "Home": return 0;
      case "End": return n - 1;
      default: return -1;
    }
  }

  // How a view comes in: "fwd" / "back" for a sub-screen and its tab, else "right" / "left" by tab order.
  function slideDir(from, to) {
    if (from === to) return "";
    if (own(SUB_VIEWS, to) && SUB_VIEWS[to] === from) return "fwd";
    if (own(SUB_VIEWS, from) && SUB_VIEWS[from] === to) return "back";
    const a = TABS.indexOf(tabOf(from));
    const b = TABS.indexOf(tabOf(to));
    return b === a ? "" : b > a ? "right" : "left";
  }

  // The site card's second line. count: logins listed; kind: the list's state (loading | empty | nomatch | error | "");
  // on: Notiq is unlocked and answered. "" while something else (state panel, error line) says what is going on.
  function siteSummary({ count, kind, on } = {}) {
    if (Number.isInteger(count) && count > 0) return count === 1 ? "1 saved login" : `${count} saved logins`;
    if (kind === "loading") return "Looking for saved logins…";
    if (on && kind === "empty") return "No saved logins yet";
    return "";
  }

  const SCAN_TEXT = {
    no_qr: "No QR code found. Make sure the whole QR code is visible on the page, then try again.",
    not_totp: "That QR code isn't a 2-step verification code.",
    migration: "That's an export of several accounts. Scan each site's own QR code instead.",
    bad_image: "Couldn't read this page. Try again.",
    capture: "This page can't be scanned (the browser doesn't allow pictures of it).",
    too_big: "The page is too large to scan. Zoom out a little, then try again.",
    locked: "Your vault is locked. Unlock it to add a code.",
    too_many: "This extension already keeps as many codes as it can (50). Remove one first.",
    login_exists: "This site already has a login in Notiq. Add the code to that login in Notiq instead.",
    bad_seed: "That isn't a valid key. Copy it again from the site's setup page.",
    unsupported: "This code uses settings Notiq doesn't support.",
    rate_limited: "Too many requests. Wait a moment, then try again.",
    unknown_op: "This needs a newer Notiq app. Update Notiq, then try again.",
    app_not_running: "Notiq isn't running. Open the app on this computer, then try again.",
    no_host: "Notiq isn't set up for this browser yet. Start the Notiq app once, then restart the browser.",
    incognito_off: "Notiq is off in private windows. Turn it on in the extension's details to use it here.",
  };
  // What the popup says after a scan. Only the issuer and account come back (never the secret).
  function scanText(res) {
    if (res && res.ok === true) {
      const name = [res.issuer, res.account].filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().slice(0, 100)).join(" · ");
      if (res.mode === "local") return { ok: true, local: true, text: `Added${name ? ` ${name}` : " a 2-step code"} to this extension.` };
      return { ok: true, text: `Found${name ? ` ${name}` : " a 2-step code"}. Choose where to save it in Notiq.` };
    }
    const e = res && typeof res.error === "string" ? res.error : "";
    return { ok: false, error: e, text: SCAN_TEXT[e] || "" };
  }

  const api = Object.freeze({ MAX, COPY_WHAT, scanText, validAccounts, filterAccounts, rowText, labels, copiedText, listText, actionText, nextRow,
    initial, statusLabel, mainPanel, TABS, SUB_VIEWS, tabOf, nextTab, slideDir, siteSummary, validCodes, groupCode, filterCodes });
  try {
    Object.defineProperty(g, "NotiqPopup", { value: api, writable: false, configurable: false, enumerable: false });
  } catch { /* already defined */ }
})(typeof globalThis !== "undefined" ? globalThis : self);
