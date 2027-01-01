// The phone's screens. Rules kept here:
//  * text only ever goes into the page with textContent;
//  * a secret is asked for when "Show" is pressed, and taken off the page again on Hide, on leaving the entry, on
//    locking and when the app goes to the background;
//  * copying never brings the value into this page;
//  * locking empties the page, the Google account's details included.
"use strict";

const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);

const ICONS = window.NOTIQ_ICONS; // icons.js

const KINDS = {
  login: ["Login", "Logins"], card: ["Card", "Cards"], ssh: ["Server", "Servers"], wifi: ["Wi-Fi", "Wi-Fi"],
  secret: ["API key", "Keys"], cert: ["Certificate", "Certificates"], database: ["Database", "Databases"],
  cloud: ["Cloud account", "Cloud"], license: ["License", "Licenses"], wallet: ["Wallet", "Wallets"], identity: ["Identity", "Identities"], codes: ["Backup codes", "Codes"], note: ["Note", "Notes"],
};
const kindOf = (kind) => (KINDS[kind] ? kind : "note");

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attributes] of ICONS[name] || ICONS.note) {
    const shape = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, value);
    svg.appendChild(shape);
  }
  return svg;
}
function setIcon(el, name) { el.replaceChildren(icon(name)); }
function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
document.querySelectorAll("[data-icon]").forEach((el) => setIcon(el, el.dataset.icon));

let items = [];
let drive = null; // what the Google Drive screen shows, as of the last refresh
let connected = null; // first start: the Google account just connected, until the vault is on the phone
let syncing = false;
let listScroll = 0;
// Folders and website groups opened by hand; all start closed. In memory only (their names come from the vault).
const opened = new Set();
let justOpened = null;
let filter = "all";
let current = null; // the id of the entry on screen
let busy = false;
let confirmAction = null;
let totpTimer = null;
let revision = null; // the vault data's version that is on screen
let settings = { autoLockS: 60, lockOnBackground: true, clipboardS: 30, theme: "system", siteIcons: false };
let fingerprintAvailable = false;
let leaveLockWatched = true;
let fingerprintOn = false;
/** null where there is no autofill. */
let autofillOn = null;
let autofillChromeOff = false;
/** The phone may freeze Notiq in the background, so autofill gets no answer. */
let autofillBackground = false;
/** Android doesn't say whether the person changed that; that they were there is kept. */
const BACKGROUND_KEY = "autofillBackgroundConfirmed";
/** Set while the autofill step of the first start isn't finished: leaving for a settings screen locks. */
const PENDING_KEY = "autofillPending";
const kept = (key) => { try { return localStorage.getItem(key) === "1"; } catch (e) { return false; } };
const keep = (key, on) => { try { if (on) localStorage.setItem(key, "1"); else localStorage.removeItem(key); } catch (e) { /* not kept */ } };
/** "Not now" on the setup card: kept on this phone. Settings still offers it. */
const SETUP_LATER_KEY = "autofillLater";
let refreshedMs = 0;
let listTab = "home"; // the dock's choice: "home", "recent", "codes" or "settings"
let codesTimer = null;
/** The codes on the 2-step tab, by entry id. In memory only. */
const codes = new Map();
let syncReason = "";
let syncFailed = false; // the app's own refresh, after unlocking, didn't get through
let sessions = 0; // goes up at every lock
let siteIcons = {}; // by website host, as data addresses; only when the setting is on. Dropped at lock.
const SCREENS = ["setup", "onboard", "locked", "list", "detail", "settings", "drive"];
/** How far in each screen is: it says which way a change of screen moves. */
const DEPTH = { setup: 0, onboard: 1, locked: 0, list: 1, detail: 2, settings: 2, drive: 3 };
/** The screens that show something of an unlocked vault. */
const OPEN_SCREENS = ["onboard", "list", "detail", "settings", "drive"];
const inside = () => OPEN_SCREENS.some((id) => !$(id).hidden);
/** Goes up whenever what is on screen is thrown away, so a late answer is dropped. */
let view = 0;

// ── messages ──

function say(text, kind) {
  document.querySelectorAll("[data-status]").forEach((el) => { el.textContent = tr(text); el.dataset.kind = kind || ""; });
}
let toastTimer = null;
function toast(text) {
  $("toast-text").textContent = tr(text);
  $("toast").classList.remove("leaving");
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $("toast").classList.add("leaving");
    toastTimer = setTimeout(hideToast, 220);
  }, 2600);
}
function hideToast() {
  clearTimeout(toastTimer);
  $("toast-text").textContent = "";
  $("toast").hidden = true;
}

/** A button says "done" where the finger is: its icon turns into a tick for a moment. */
function tick(button) {
  const before = button.querySelector("svg");
  if (!before || button.classList.contains("copied")) return;
  const mark = icon("check");
  before.replaceWith(mark);
  button.classList.add("copied");
  setTimeout(() => { mark.replaceWith(before); button.classList.remove("copied"); }, 1400);
}
function ask(text, yes, action) {
  closeConfirm();
  $("confirm-text").textContent = text;
  $("confirm-yes").textContent = yes;
  confirmAction = action;
  $("confirm").hidden = false;
}
function closeConfirm() { $("confirm-now").hidden = true; $("confirm-now").onclick = null; $("confirm").hidden = true; confirmAction = null; }
const messageOf = (e) => (e && e.message ? (e.code === "locked" ? "The vault is locked." : e.message) : "Something went wrong.");

// ── screens ──

let cascadeTimer = null;
function screen(name) {
  const from = SCREENS.find((id) => !$(id).hidden);
  if (from !== name) {
    for (const id of SCREENS) $(id).classList.remove("enter-forward", "enter-back", "enter-gate", "enter-unlock");
    const opening = name === "list" && (from === "locked" || from === "setup");
    if (opening) {
      $("items").classList.add("cascade");
      clearTimeout(cascadeTimer);
      cascadeTimer = setTimeout(() => $("items").classList.remove("cascade"), 800);
    }
    $(name).classList.add(opening ? "enter-unlock" : DEPTH[name] === 0 ? "enter-gate" : DEPTH[name] >= DEPTH[from] ? "enter-forward" : "enter-back");
  }
  for (const id of SCREENS) $(id).hidden = id !== name;
  // The dock belongs to the tabs; an open entry or the Drive screen has the whole height.
  $("dock").hidden = name !== "list" && name !== "settings";
  markDock();
  // Codes aren't kept, or fetched, behind another screen.
  if (name !== "list") stopCodes();
  // Nor does a password typed in Settings wait for whoever comes back to it.
  if (name !== "settings") { fingerForm(false); clearTools(); }
  if (name !== "onboard") $("onboard-password").value = "";
}

/** Takes everything that came out of the vault off the page. */
function forget() {
  hideSecrets();
  clearTools();
  cancelPendingCopy();
  clearTimeout(searchTimer);
  $("clear-search").hidden = true;
  $("website").textContent = "";
  syncReason = "";
  siteIcons = {};
  sessions += 1;
  view += 1;
  items = [];
  current = null;
  clearInterval(totpTimer);
  drive = null;
  listScroll = 0;
  opened.clear();
  stopCodes();
  listTab = "home";
  syncFailed = false;
  clearTimeout(spinTimer);
  spin(false);
  closeConfirm();
  clearDrive();
  closeDisconnect();
  for (const id of ["home-recent", "detail-badge", "items", "recent", "chips", "fields", "quick", "codes", "passkeys"]) $(id).replaceChildren();
  $("passkeys").hidden = true;
  $("stale").hidden = true;
  $("stale").textContent = "";
  $("quick").hidden = true;
  $("finger-form").hidden = true;
  $("finger-password").value = "";
  for (const id of ["detail-title", "detail-sub", "detail-notice", "detail-updated", "totp-code", "totp-ring", "summary", "sync-sub", "settings-drive-sub"]) $(id).textContent = "";
  $("search").value = "";
  filter = "all";
  revision = null;
  hideToast();
}

const TITLES = { home: "Vault", recent: "Recent", codes: "Codes" };

const DOCK = ["home", "recent", "codes", "settings"];

function markDock() {
  // The mark behind the chosen tab slides there (style.css reads the number).
  $("dock").style.setProperty("--at", String(Math.max(0, DOCK.indexOf(listTab))));
  $("dock").querySelectorAll("button").forEach((b) => {
    if (b.dataset.tab === listTab) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
}

/** What a tab shows comes in from the side it lies on in the dock. */
function slideIn(from, to) {
  const way = DOCK.indexOf(to) > DOCK.indexOf(from) ? "slide-from-right" : "slide-from-left";
  const views = { home: ["chips", "sync-strip", "home-recent", "items"], recent: ["recent"], codes: ["codes"] }[to] || [];
  for (const id of views) {
    const el = $(id);
    el.classList.remove("slide-from-right", "slide-from-left");
    void el.offsetWidth; // so the same movement can run again
    el.classList.add(way);
  }
}

/** Draws the list screen for the dock's choice. */
function drawTabs() {
  if (listTab === "settings") listTab = "home";
  markDock();
  drawAutofillSetup();
  $("list-title").textContent = tr(TITLES[listTab]);
  const home = listTab === "home";
  document.querySelector("#list .bar-logo").hidden = !home;
  for (const id of ["chips", "sync-strip", "items"]) $(id).hidden = !home;
  if (!home) $("home-recent").hidden = true;
  $("recent").hidden = listTab !== "recent";
  $("codes").hidden = listTab !== "codes";
  if (!home) $("stale").hidden = true; else drawStrip();
  if (listTab === "codes") { drawCodes(); return; }
  stopCodes();
  if (home) drawItems(); else drawRecent();
}

/** A tap on the dock. The tabs besides Home are one step in the phone's history, so Back returns to Home. */
async function showTab(name) {
  cancelPendingCopy();
  say("");
  if (name === "settings") { await openSettings(); return; }
  const wasSettings = !$("settings").hidden;
  const from = listTab;
  listTab = name;
  if (wasSettings) await backToList();
  else { drawTabs(); if (from !== name) slideIn(from, name); }
  window.scrollTo(0, 0);
  if (name === "home") {
    if (history.state && history.state.tab) { swallowPop = true; history.back(); }
  } else if (!history.state || history.state.tab !== true) history.pushState({ tab: true }, "");
}
for (const b of document.querySelectorAll("#dock button")) b.addEventListener("click", () => showTab(b.dataset.tab));
// With the keyboard up there is no room for the dock.
const typing = (el) => !!el && el.tagName === "INPUT" && ["search", "password", "text"].includes(el.type);
document.addEventListener("focusin", (ev) => { $("dock").classList.toggle("away", typing(ev.target)); });
document.addEventListener("focusout", () => { $("dock").classList.remove("away"); });

async function backToList() {
  hideSecrets();
  cancelPendingCopy();
  const mine = ++view;
  current = null;
  clearInterval(totpTimer);
  $("fields").replaceChildren();
  $("quick").replaceChildren();
  $("finger-form").hidden = true;
  $("finger-password").value = "";
  $("totp-code").textContent = "";
  $("totp-ring").replaceChildren();
  closeDisconnect();
  say("");
  if (listTab === "settings") { await openSettings(); return; }
  const status = await invoke("vault_status");
  if (mine !== view) return;
  if (!status.unlocked) { await sync(); return; }
  // The data may have changed while another screen was up.
  if (status.revision !== revision) { revision = status.revision; await openList(status.summary); return; }
  drawStrip();
  screen("list");
  drawTabs();
  window.scrollTo(0, listScroll);
}

function hideSecrets() {
  document.querySelectorAll("[data-reveal]").forEach((eye) => eye.hideValue());
}

// ── actions ──

/** Runs one action at a time and shows what it ended in. */
async function run(working, action, done, button) {
  if (busy) return;
  busy = true;
  closeConfirm();
  say(working);
  const off = [...document.querySelectorAll("form button, #connect, #change-account, #refresh, #drive-refresh, #finger-unlock")];
  off.forEach((b) => { b.disabled = true; });
  if (button) button.dataset.working = "";
  try {
    await action();
    say("");
    if (done) toast(done);
  } catch (e) {
    if (e && e.code === "cancelled") say(""); else say(messageOf(e), "error");
    // Google said no during the download: back to connecting.
    if (e && e.code === "signIn") connected = null;
    const field = button && button.form && button.form.querySelector("input");
    if (field && e && e.code === "wrongPassword") {
      field.classList.add("shake");
      setTimeout(() => field.classList.remove("shake"), 600);
    }
    if (e && e.code === "deviceGone") askDeviceGone(e.ids);
  } finally {
    busy = false;
    off.forEach((b) => { b.disabled = false; });
    if (button) delete button.dataset.working;
    await sync();
    if (!$("settings").hidden) drawSettings();
  }
}

/** Takes the password out of its field, so it doesn't stay on the screen. */
function take(id) { const v = $(id).value; $(id).value = ""; return v; }

$("connect").addEventListener("click", () => run("", async () => { connected = await invoke("vault_connect"); }, "", $("connect")));
$("change-account").addEventListener("click", () => {
  connected = null;
  $("setup-password").value = "";
  drawSetup();
  $("connect").click();
});
$("setup-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const password = take("setup-password");
  let downloaded = false;
  run("Downloading your vault…", async () => { await invoke("vault_refresh", { password }); downloaded = true; }, "Your vault is on this phone.", ev.target.querySelector('[type="submit"]'))
    .then(() => { if (downloaded) startOnboarding(); });
});
$("unlock-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const password = take("unlock-password");
  run("", () => invoke("vault_unlock", { password }), "", ev.target.querySelector('[type="submit"]'));
});
// "Disconnect Google Drive" sits on the lock screen and on the Google Drive screen; both open the same modal.
for (const id of ["remove-open", "disconnect-open"]) $(id).addEventListener("click", openDisconnect);
$("disconnect-cancel").addEventListener("click", dismissDisconnect);
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !$("disconnect").hidden) dismissDisconnect(); });
$("disconnect-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const password = take("disconnect-password") || null;
  run("", async () => { await invoke("vault_remove_copy", { password }); forgetRecent(); dismissDisconnect(); }, "Google Drive is disconnected.", ev.target.querySelector('[type="submit"]'));
});
$("refresh").addEventListener("click", () => refresh());
$("drive-refresh").addEventListener("click", () => refresh(null, $("drive-refresh")));
$("sync-strip").addEventListener("click", openDrive);
$("settings-drive").addEventListener("click", openDrive);
window.addEventListener("scroll", () => document.documentElement.classList.toggle("scrolled", window.scrollY > 4), { passive: true });
// Locking always works, also while a refresh is running. The page is emptied first.
document.querySelectorAll("[data-lock]").forEach((b) => b.addEventListener("click", async () => {
  closeConfirm();
  forget();
  screen("locked");
  say("");
  await invoke("vault_lock");
  await sync();
}));
initTools();
const goBack = () => { if (history.state && history.state.entry) history.back(); else backToList(); };
$("back").addEventListener("click", goBack);
$("drive-back").addEventListener("click", goBack);
window.addEventListener("popstate", () => {
  if (swallowPop) { swallowPop = false; return; }
  if (!$("disconnect").hidden) { closeDisconnect(); say(""); return; }
  // An entry or the Drive screen goes back to the tab under it; a tab goes back to Home.
  if (!$("detail").hidden || !$("drive").hidden) backToList();
  else if (inside() && listTab !== "home") {
    listTab = "home";
    if (!$("settings").hidden) backToList(); else drawTabs();
  }
});
document.querySelectorAll("[data-setting]").forEach((group) => group.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
  const key = group.dataset.setting;
  change({ [key]: key === "theme" ? b.dataset.value : Number(b.dataset.value) });
})));
$("set-background").addEventListener("click", () => change({ lockOnBackground: !settings.lockOnBackground }));
$("set-icons").addEventListener("click", async () => {
  await change({ siteIcons: !settings.siteIcons });
  // Turned off: they are gone from the page too (the Rust side removes the file).
  if (!settings.siteIcons) siteIcons = {}; else loadIcons();
});
const fingerForm = (open) => { $("finger-form").hidden = !open; $("finger-password").value = ""; };
$("set-finger").addEventListener("click", async () => {
  if (fingerprintOn && settings.verifySecrets) { say(tr("Turn off secret verification first."), "error"); return; }
  if (!fingerprintOn) { fingerForm($("finger-form").hidden); return; }
  fingerForm(false);
  await run("", async () => { await invoke("vault_fingerprint_disable"); }, "Fingerprint unlock is off.");
});
$("set-autofill").addEventListener("click", setUpAutofill);
$("set-battery").addEventListener("click", openBattery);
$("autofill-setup-go").addEventListener("click", setUpAutofill);
$("autofill-setup-later").addEventListener("click", () => {
  try { localStorage.setItem(SETUP_LATER_KEY, "1"); } catch (e) { /* asked again */ }
  $("autofill-setup").hidden = true;
});
$("finger-cancel").addEventListener("click", () => fingerForm(false));
$("finger-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const password = take("finger-password");
  run("Waiting for your fingerprint…", async () => { await withFinger("vault_fingerprint_enable", { password }); fingerForm(false); }, "Fingerprint unlock is on.", ev.target.querySelector('[type="submit"]'));
});
$("finger-unlock").addEventListener("click", unlockByFinger);
$("onboard-finger-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const password = take("onboard-password");
  let on = false;
  run("Waiting for your fingerprint…", async () => { await withFinger("vault_fingerprint_enable", { password }); on = true; }, "Fingerprint unlock is on.", ev.target.querySelector('[type="submit"]'))
    .then(() => { if (on && inside()) onboard("autofill"); });
});
$("onboard-finger-skip").addEventListener("click", () => { $("onboard-password").value = ""; say(""); onboard("autofill"); });
$("onboard-go").addEventListener("click", setUpAutofill);
$("onboard-later").addEventListener("click", () => {
  keep(SETUP_LATER_KEY, true);
  keep(PENDING_KEY, false);
  onboarding = null;
  screen("list");
  drawTabs();
});

// A touch keeps the vault open. The Rust side keeps the time; this only says that someone is here.
let lastTouch = 0;
for (const type of ["pointerdown", "keydown", "input", "scroll"]) {
  document.addEventListener(type, () => {
    const now = Date.now();
    if (!inside() || now - lastTouch < 2000) return;
    lastTouch = now;
    invoke("vault_touch").catch(() => {});
  }, { capture: true, passive: true });
}
let insetTimer = null;
const insetsSoon = () => { clearTimeout(insetTimer); insetTimer = setTimeout(applyInsets, 250); };
window.addEventListener("resize", insetsSoon);
document.addEventListener("focusin", insetsSoon);
document.addEventListener("focusout", insetsSoon);
$("totp-copy").addEventListener("click", () => { if (current) copyCode(current, $("totp-copy")); });
$("confirm-yes").addEventListener("click", () => { const a = confirmAction; closeConfirm(); if (a) a(); });
$("confirm-no").addEventListener("click", closeConfirm);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (!fingering) away = true;
    hideSecrets();
    stopCodes();
    clearTools();
    cancelPendingCopy();
    closeConfirm();
    // A password typed and not sent doesn't wait for whoever picks the phone up next.
    document.querySelectorAll('input[type="password"]').forEach((field) => { field.value = ""; });
    // The page is emptied now, so nothing of the vault is there on the way back, also while a refresh is running.
    // When what covers the app is Google's own screen, the Rust side stays unlocked and the next sync draws it again.
    if (settings.lockOnBackground && inside()) {
      closeConfirm();
      forget();
      screen("locked");
      // While something is running, Android's own report does the locking: it can tell Google's screen apart.
      if (!busy || !leaveLockWatched) invoke("vault_left").catch(() => {});
    }
  } else {
    applyInsets();
    const back = () => { if (listTab === "codes" && !$("list").hidden && !codesTimer) drawCodes(); };
    if (away) { away = false; arrive().then(back); } else sync().then(back);
  }
});

// Also while something is running: a lock that happens meanwhile must reach the page.
setInterval(() => { sync(); }, 5000);
applyInsets();
setTimeout(applyInsets, 800);
loadSettings().catch(() => {}).then(arrive);
