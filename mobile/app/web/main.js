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
let refreshedMs = 0;
let listTab = "home"; // the dock's choice: "home", "recent", "codes" or "settings"
let codesTimer = null;
/** The codes on the 2-step tab, by entry id. In memory only. */
const codes = new Map();
let syncFailed = false; // the app's own refresh, after unlocking, didn't get through
let sessions = 0; // goes up at every lock
let siteIcons = {}; // by website host, as data addresses; only when the setting is on. Dropped at lock.
const SCREENS = ["setup", "locked", "list", "detail", "settings", "drive"];
/** How far in each screen is: it says which way a change of screen moves. */
const DEPTH = { setup: 0, locked: 0, list: 1, detail: 2, settings: 2, drive: 3 };
/** The screens that show something of an unlocked vault. */
const OPEN_SCREENS = ["list", "detail", "settings", "drive"];
const inside = () => OPEN_SCREENS.some((id) => !$(id).hidden);
/** Goes up whenever what is on screen is thrown away, so a late answer is dropped. */
let view = 0;

// ── messages ──

function say(text, kind) {
  document.querySelectorAll("[data-status]").forEach((el) => { el.textContent = text; el.dataset.kind = kind || ""; });
}
let toastTimer = null;
function toast(text) {
  $("toast-text").textContent = text;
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
  $("confirm-text").textContent = text;
  $("confirm-yes").textContent = yes;
  confirmAction = action;
  $("confirm").hidden = false;
}
function closeConfirm() { $("confirm").hidden = true; confirmAction = null; }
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
  if (name !== "settings") fingerForm(false);
}

/** Takes everything that came out of the vault off the page. */
function forget() {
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
  for (const id of ["items", "recent", "chips", "fields", "quick", "codes", "passkeys"]) $(id).replaceChildren();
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

/** Shows the screen that fits the vault's state. */
async function sync() {
  const asked = view;
  const status = await invoke("vault_status");
  if (asked !== view) return; // locked or moved on meanwhile: this answer is about what was there before
  fingerprintOn = status.fingerprint;
  $("finger-unlock").hidden = !status.fingerprint;
  if (!status.unlocked) {
    if (inside()) forget();
    if (status.hasCopy) connected = null; // the account isn't named on a locked screen
    drawSetup();
    screen(status.hasCopy ? "locked" : "setup");
    if (status.waitS > 0) say(`Too many wrong passwords. Try again in ${status.waitS} s.`, "error");
    return;
  }
  if (connected) { connected = null; drawSetup(); }
  if (status.summary) refreshedMs = status.summary.refreshedMs;
  const showing = inside();
  if (showing && status.revision === revision) return;
  if (!$("settings").hidden || !$("drive").hidden) {
    const mine = view;
    const [found] = await Promise.all([invoke("vault_items"), loadDrive(mine)]);
    if (mine !== view) return;
    items = found;
    revision = status.revision;
    drawSettings();
    drawDrive();
    return;
  }
  revision = status.revision;
  // The data changed under an open screen (refreshed, or something expired): what is shown is drawn again.
  if (showing) { $("fields").replaceChildren(); clearInterval(totpTimer); }
  await openList(status.summary);
  if (!showing) autoSync(); // not waited for: the list is already there
}

// ── syncing by itself ──

/** A copy younger than this is not fetched again just because the vault was unlocked. */
const FRESH_MS = 60_000;

/** Not getting through says nothing about the vault; anything else about what Drive holds is said. */
const QUIET_CODES = ["offline", "signIn", "locked", "interrupted", "busy", "cancelled"];

/**
 * After unlocking: a quiet refresh. No Google screen, and no message when it merely doesn't get through. It runs
 * beside the user's actions (it is not `busy`), so locking, unlocking and leaving work as if it weren't there.
 */
async function autoSync() {
  if (busy || syncing || !inside() || Date.now() - refreshedMs < FRESH_MS) return;
  if (navigator.onLine === false) { syncFailed = true; drawStrip(); return; }
  const since = Date.now();
  const session = sessions;
  spin(true);
  let failure = null;
  try {
    await invoke("vault_refresh", { password: null, quiet: true });
  } catch (e) { failure = e || {}; }
  // Locked (or disconnected) meanwhile: this answer belongs to what was there before.
  if (session !== sessions) return;
  syncFailed = !!failure;
  // Whether a PC was removed on purpose is still asked; the arrows stop first, so the answer can be acted on.
  if (failure && failure.code === "deviceGone") { spin(false); askDeviceGone(failure.ids); }
  else {
    if (failure && !QUIET_CODES.includes(failure.code)) say(messageOf(failure), "error");
    spinTimer = setTimeout(() => spin(false), Math.max(0, 800 - (Date.now() - since)));
  }
  // An entry being read stays open: it is read again in place.
  if (!$("detail").hidden && current) await reread(current);
  else await sync();
}

/** The open entry, with the data as it is now. Gone meanwhile: back to the list. */
async function reread(id) {
  const mine = view;
  const status = await invoke("vault_status");
  if (mine !== view) return;
  if (!status.unlocked || status.revision === revision) { await sync(); return; }
  const found = await invoke("vault_items");
  if (mine !== view) return;
  items = found;
  revision = status.revision;
  if (items.some((i) => i.id === id)) await openEntry(id); else await openList(status.summary);
}

/** The Drive details are kept in the phone's copy: reading them asks Google nothing. */
async function loadDrive(mine) {
  let got = null;
  try { got = await invoke("vault_drive"); } catch (e) { /* the screens say there is nothing to show */ }
  if (mine === view) drive = got;
}

async function openList(summary) {
  const mine = ++view;
  const [found] = await Promise.all([invoke("vault_items"), loadDrive(mine)]);
  if (mine !== view) return;
  items = found;
  current = null;
  $("summary").textContent = `${items.length} ${items.length === 1 ? "item" : "items"}`;
  drawStrip();
  drawChips();
  drawItems();
  screen("list");
  drawTabs();
  loadIcons(); // not waited for
}

// ── website icons ──

const SAFE_ICON = /^data:image\/(png|jpeg|x-icon);base64,[A-Za-z0-9+/]+={0,2}$/;

/** One run at a time, so no site is asked twice at once. */
let loadingIcons = false;
/** The icons the phone has first, then (the sites are asked by the Rust side) the ones it gets now. */
async function loadIcons() {
  if (loadingIcons || !settings.siteIcons || !inside()) return;
  loadingIcons = true;
  try { await runIcons(); } finally { loadingIcons = false; }
}
async function runIcons() {
  const session = sessions;
  const commands = navigator.onLine === false ? ["vault_icons"] : ["vault_icons", "vault_icons_fetch"];
  for (const command of commands) {
    let got = null;
    try { got = await invoke(command); } catch (e) { return; /* the letters and symbols stay */ }
    if (session !== sessions || !settings.siteIcons) return;
    if (got && JSON.stringify(got) !== JSON.stringify(siteIcons)) {
      siteIcons = got;
      redrawIcons();
    }
  }
}
function redrawIcons() {
  if ($("list").hidden) return;
  if (listTab === "home") drawItems(); else if (listTab === "recent") drawRecent(); else if (listTab === "codes") drawCodes();
}

/** Puts the website's icon in a badge, when there is one. */
function withIcon(badge, host) {
  const data = host && settings.siteIcons ? siteIcons[host] : null;
  if (!data || !SAFE_ICON.test(data)) return false;
  const img = document.createElement("img");
  img.alt = "";
  img.src = data;
  badge.replaceChildren(img);
  badge.classList.add("has-icon");
  return true;
}

function drawChips() {
  const present = [...new Set(items.map((i) => kindOf(i.kind)))];
  const order = Object.keys(KINDS).filter((k) => present.includes(k));
  const extra = items.some((i) => i.hasPasskey) ? [["passkey", "Passkeys"]] : [];
  if (filter !== "all" && !order.includes(filter) && !extra.some(([k]) => k === filter)) filter = "all";
  const chips = [["all", "All"], ...extra, ...order.map((k) => [k, KINDS[k][1]])].map(([key, label]) => {
    const b = make("button", "", label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(filter === key));
    // Only the marks change, so the row of chips keeps its place under the finger.
    b.addEventListener("click", () => {
      filter = key;
      $("chips").querySelectorAll("button").forEach((other) => other.setAttribute("aria-pressed", String(other === b)));
      drawItems();
    });
    return b;
  });
  $("chips").replaceChildren(...(order.length > 1 || extra.length ? chips : []));
}

/** The website a login belongs to, by the desktop's own rule; null for anything else. */
function websiteOf(i) {
  if (i.kind !== "login" || !i.site) return null;
  return window.NOTIQ_SITES.registrableDomain(i.site) || i.site;
}

/** The entries as the folders they are in. */
function treeOf(list) {
  const root = { folders: new Map(), items: [] };
  for (const i of list) {
    let at = root;
    for (const name of i.folder.split("/").filter(Boolean)) {
      if (!at.folders.has(name)) at.folders.set(name, { folders: new Map(), items: [] });
      at = at.folders.get(name);
    }
    at.items.push(i);
  }
  return root;
}
const countOf = (node) => node.items.length + [...node.folders.values()].reduce((n, child) => n + countOf(child), 0);

/** A row that opens and closes what is under it: a folder or a website group. */
function drawBranch({ id, mark, name, note, forced, children }) {
  const open = forced || opened.has(id);
  const li = make("li", "branch");
  const head = make("button", "node");
  head.type = "button";
  head.dataset.node = id;
  head.setAttribute("aria-expanded", String(open));
  const text = make("span", "item-text");
  text.appendChild(make("span", "item-title node-name", name));
  if (note) text.appendChild(make("span", "item-sub", note.text));
  head.append(mark, text);
  if (note === null) head.appendChild(make("span", "count", String(countOf(children.node))));
  const twist = make("span", "chevron");
  twist.appendChild(icon("chevron"));
  head.appendChild(twist);
  // While searching or filtering everything is open, so there is nothing to close.
  head.addEventListener("click", (ev) => {
    if (forced) return;
    if (!opened.delete(id)) opened.add(id);
    justOpened = id;
    drawItems();
    justOpened = null;
    // Pressed from a keyboard (no taps counted): the focus stays on the row. A finger needs no ring around it.
    const again = ev.detail === 0 ? [...$("items").querySelectorAll("[data-node]")].find((b) => b.dataset.node === id) : null;
    if (again) again.focus({ preventScroll: true });
  });
  li.appendChild(head);
  if (open) {
    const under = make("ul", justOpened === id ? "children opened" : "children");
    under.append(...children.rows());
    li.appendChild(under);
  }
  return li;
}

/** One folder level: its folders first, then its entries, the logins of one website (two or more) together. */
function drawLevel(node, path, forced) {
  const folders = [...node.folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => {
    const where = path ? `${path}/${name}` : name;
    const mark = make("span", "badge folder");
    mark.appendChild(icon("folder"));
    return drawBranch({ id: `f:${where}`, mark, name, note: null, forced, children: { node: child, rows: () => drawLevel(child, where, forced) } });
  });
  const sites = new Map();
  for (const i of node.items) {
    const site = websiteOf(i);
    if (site) sites.set(site, [...(sites.get(site) || []), i]);
  }
  const placed = new Set();
  const entries = [];
  for (const i of node.items) {
    const site = websiteOf(i);
    const members = site ? sites.get(site) : null;
    if (!members || members.length < 2) { entries.push(drawRow(i)); continue; }
    if (placed.has(site)) continue;
    placed.add(site);
    const mark = make("span", "badge site", [...site][0].toUpperCase());
    withIcon(mark, members.map((m) => m.site).find((h) => siteIcons[h]));
    entries.push(drawBranch({ id: `s:${path}/${site}`, mark, name: site, note: { text: `${members.length} logins` }, forced, children: { rows: () => members.map((m) => drawRow(m)) } }));
  }
  return [...folders, ...entries];
}

function drawItems() {
  const words = $("search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const ofKind = (i) => filter === "all" || (filter === "passkey" ? !!i.hasPasskey : kindOf(i.kind) === filter);
  const shown = items.filter((i) => ofKind(i) && words.every((w) => i.search.includes(w)));
  const narrowed = words.length > 0 || filter !== "all";
  const rows = [];
  // Favourites are a shortcut: they also stay where they are in the folders. (Not while searching: no doubles.)
  const starred = narrowed ? [] : shown.filter((i) => i.starred);
  if (starred.length) rows.push(make("li", "section-title", "Favourites"), ...starred.map((i) => drawRow(i, true)), make("li", "section-title", "All items"));
  rows.push(...drawLevel(treeOf(shown), "", narrowed));
  rows.forEach((li, n) => li.style.setProperty("--i", String(Math.min(n, 10))));
  $("items").replaceChildren(...rows);
  $("empty").hidden = shown.length > 0;
  $("empty").textContent = items.length === 0 ? "This vault has nothing in it yet." : "Nothing matches.";
}

/** The picture in front of a row: the website's icon or first letter for a login of a site, else what kind it is. */
function badgeOf(i) {
  const badge = make("span", "badge");
  badge.dataset.kind = kindOf(i.kind);
  if (i.kind !== "login" || !i.site) badge.appendChild(icon(kindOf(i.kind)));
  else if (!withIcon(badge, i.site)) {
    const name = websiteOf(i) || i.title;
    badge.textContent = [...name.replace(/^www./, "")][0].toUpperCase();
    badge.classList.add("letter", `tone-${[...name].reduce((n, c) => (n * 31 + c.codePointAt(0)) % 4, 0)}`);
  }
  return badge;
}

function drawRow(i, withFolder) {
    const li = make("li");
    const row = make("button", "item");
    row.type = "button";
    const badge = badgeOf(i);
    const text = make("span", "item-text");
    text.appendChild(make("span", "item-title", i.title));
    // Inside the folders the folder's name is already above the row.
    const sub = [i.subtitle, withFolder ? i.folder : ""].filter(Boolean).join(" · ") || KINDS[kindOf(i.kind)][0];
    text.appendChild(make("span", "item-sub", sub));
    row.append(badge, text);
    if (i.hasPasskey) row.appendChild(make("span", "tag", "Passkey"));
    if (i.hasTotp) row.appendChild(make("span", "tag", "2-step"));
    row.addEventListener("click", () => openEntry(i.id));
    li.appendChild(row);
    return li;
}

async function openEntry(id) {
  const mine = ++view;
  if (!$("list").hidden) listScroll = window.scrollY;
  say("");
  let d;
  try { d = await invoke("vault_detail", { id }); } catch (e) { say(messageOf(e), "error"); await sync(); return; }
  if (mine !== view) return;
  current = id;
  remember(id);
  stopCodes();
  drawPasskeys(d.passkeys || []);
  $("detail-title").textContent = d.title;
  $("detail-sub").textContent = [KINDS[kindOf(d.kind)][0], d.folder].filter(Boolean).join(" · ");
  $("detail-notice").textContent = d.notice || "";
  $("detail-notice").hidden = !d.notice;
  $("fields").replaceChildren(...d.fields.map((f) => drawField(id, f)));
  const quick = d.kind === "login" ? ["username", "password"].map((key) => d.fields.find((f) => f.key === key)).filter(Boolean) : [];
  $("quick").replaceChildren(...quick.map((f) => {
    const b = make("button");
    b.type = "button";
    b.append(icon("copy"), make("span", "", `Copy ${f.label.toLowerCase()}`));
    b.addEventListener("click", () => copyOut("vault_copy", { id, key: f.key }, f.label, b));
    return b;
  }));
  $("quick").hidden = quick.length === 0;
  $("detail-updated").textContent = `Changed ${new Date(d.updatedMs).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`;
  startTotp(id, d.hasTotp, mine);
  screen("detail");
  window.scrollTo(0, 0);
  // So that the phone's Back button comes back to the list, on the tab it was opened from.
  if (!history.state || history.state.entry !== true) history.pushState({ entry: true }, "");
}

/** A ring that empties as a code runs out, with the seconds in it. Its colour says how long is left. */
function countdown() {
  const el = make("span", "ring");
  el.setAttribute("role", "timer");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 36 36");
  svg.setAttribute("aria-hidden", "true");
  const [track, arc] = ["ring-track", "ring-arc"].map((name) => {
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    for (const [key, value] of Object.entries({ class: name, cx: "18", cy: "18", r: "15.5", pathLength: "100" })) circle.setAttribute(key, value);
    return circle;
  });
  svg.append(track, arc);
  const number = make("span", "ring-number");
  el.append(svg, number);
  let shown = null;
  return {
    el,
    /** Returns the level: "ok", "soon" or "low". */
    set(left, period) {
      // The arc heads for where it will be a second from now, so it moves without steps.
      const gone = 100 - (Math.max(0, left - 1) / period) * 100;
      // A new code fills the ring at once instead of winding back.
      arc.style.transition = shown !== null && gone < shown ? "none" : "";
      shown = gone;
      arc.style.strokeDashoffset = String(gone);
      number.textContent = String(left);
      el.setAttribute("aria-label", `New code in ${left} seconds`);
      el.dataset.level = left <= 5 ? "low" : left <= 10 ? "soon" : "ok";
      return el.dataset.level;
    },
  };
}

/** What is known about a login's passkeys. Their keys never come to this page. */
function drawPasskeys(list) {
  $("passkeys").replaceChildren(...list.map((p) => {
    const row = make("div", "row");
    const mark = make("span", "row-icon");
    setIcon(mark, "finger");
    const text = make("span", "row-text");
    text.append(make("span", "row-title", p.site), make("span", "row-sub", [p.user, p.created ? `Passkey made ${p.created}` : "Passkey"].filter(Boolean).join(" · ")));
    row.append(mark, text);
    return row;
  }));
  $("passkeys").hidden = list.length === 0;
}

// ── recently used ──

// Only the entries' ids and when they were used are kept (random ids, they say nothing about the vault); the names
// are looked up after unlocking.
const RECENT_KEY = "notiq.recent";
const RECENT_MAX = 20;
function recentUses() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(list) ? list.filter((u) => u && typeof u.id === "string" && typeof u.at === "number").slice(0, RECENT_MAX) : [];
  } catch (e) { return []; }
}
function remember(id) {
  const next = [{ id, at: Date.now() }, ...recentUses().filter((u) => u.id !== id)].slice(0, RECENT_MAX);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch (e) { /* not kept */ }
}
function forgetRecent() { try { localStorage.removeItem(RECENT_KEY); } catch (e) { /* nothing kept */ } }

// ── the 2-step tab ──

/** What a row of "Recent" copies in one tap. A wallet's secrets are never copied this way. */
const QUICK_KEY = { login: ["password", "Password"], wifi: ["password", "Password"], database: ["password", "Password"], card: ["number", "Card number"], secret: ["key", "Key"], license: ["licenseKey", "License key"] };

function drawRecent() {
  const words = $("search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const today = new Date().toDateString();
  const rows = [];
  let heading = "";
  for (const use of recentUses()) {
    const i = items.find((x) => x.id === use.id);
    if (!i || !words.every((w) => i.search.includes(w))) continue;
    const group = new Date(use.at).toDateString() === today ? "Today" : "Earlier";
    if (group !== heading) { heading = group; rows.push(make("li", "section-title", group)); }
    const li = drawRow(i, true);
    const quick = QUICK_KEY[kindOf(i.kind)];
    if (quick) {
      const [key, label] = quick;
      const copy = make("button", "icon");
      copy.type = "button";
      copy.setAttribute("aria-label", `Copy ${label.toLowerCase()} of ${i.title}`);
      setIcon(copy, "copy");
      copy.addEventListener("click", () => copyOut("vault_copy", { id: i.id, key }, label, copy));
      li.classList.add("with-copy");
      li.appendChild(copy);
    }
    rows.push(li);
  }
  $("recent").replaceChildren(...rows);
  $("empty").hidden = rows.length > 0;
  $("empty").textContent = words.length ? "Nothing matches." : "What you open or copy shows up here.";
}

const TITLES = { home: "Notiq", recent: "Recent", codes: "Codes" };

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
  const views = { home: ["chips", "sync-strip", "items"], recent: ["recent"], codes: ["codes"] }[to] || [];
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
  $("list-title").textContent = TITLES[listTab];
  const home = listTab === "home";
  document.querySelector("#list .bar-logo").hidden = !home;
  for (const id of ["chips", "sync-strip", "items"]) $(id).hidden = !home;
  $("recent").hidden = listTab !== "recent";
  $("codes").hidden = listTab !== "codes";
  if (!home) $("stale").hidden = true; else drawStrip();
  if (listTab === "codes") { drawCodes(); return; }
  stopCodes();
  if (home) drawItems(); else drawRecent();
}

/** A tap on the dock. The tabs besides Home are one step in the phone's history, so Back returns to Home. */
async function showTab(name) {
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

function stopCodes() {
  clearInterval(codesTimer);
  codesTimer = null;
  codes.clear();
  $("codes").replaceChildren();
}

function drawCodes() {
  stopCodes();
  if (document.hidden) return; // drawn when the app is back
  const words = $("search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((i) => i.hasTotp && words.every((w) => i.search.includes(w)));
  $("empty").hidden = shown.length > 0;
  $("empty").textContent = items.some((i) => i.hasTotp) ? "Nothing matches." : "No 2-step codes in this vault.";
  $("codes").replaceChildren(...shown.map((i) => {
    const li = make("li");
    const row = make("button", "item code-row");
    row.type = "button";
    row.dataset.id = i.id;
    const text = make("span", "item-text");
    text.append(make("span", "item-title", i.title), make("span", "item-sub", i.subtitle || i.folder));
    const timer = countdown();
    row.countdown = timer;
    row.append(badgeOf(i), text, make("span", "code-value", "··· ···"), timer.el);
    row.setAttribute("aria-label", `Copy the 2-step code of ${i.title}`);
    row.addEventListener("click", async () => { remember(i.id); await copyOut("vault_copy_totp", { id: i.id }, "2-step code", null); });
    li.appendChild(row);
    return li;
  }));
  codesTimer = setInterval(tickCodes, 1000);
  tickCodes();
}

/** Counts down, and asks for a new code only when the one shown has run out. */
async function tickCodes() {
  const mine = view;
  for (const row of $("codes").querySelectorAll(".code-row")) {
    const id = row.dataset.id;
    let code = codes.get(id);
    if (!code || (!code.asking && Date.now() >= code.until)) {
      codes.set(id, { asking: true });
      try {
        const now = await invoke("vault_totp", { id });
        if (mine !== view || !row.isConnected) return;
        code = { text: `${now.code.slice(0, 3)} ${now.code.slice(3)}`, until: Date.now() + now.remaining * 1000, period: now.period || 30 };
        codes.set(id, code);
      } catch (e) {
        if (mine === view) { stopCodes(); await sync(); }
        return;
      }
    }
    if (code.asking) continue;
    const left = Math.max(0, Math.ceil((code.until - Date.now()) / 1000));
    row.querySelector(".code-value").textContent = code.text;
    row.dataset.level = row.countdown.set(left, code.period);
  }
}

const MASK = "••••••••";

function drawField(id, f) {
  const row = make("div", "field");
  const main = make("div", "field-main");
  main.appendChild(make("span", "field-label", f.label));
  const value = make("span", "field-value");
  const base = `field-value${f.multiline ? " multi" : ""}${f.secret ? " mono" : ""}`;
  const mask = () => { value.textContent = MASK; value.className = "field-value masked"; };
  if (f.secret) mask(); else { value.textContent = f.value; value.className = base; }
  main.appendChild(value);
  row.appendChild(main);
  if (f.secret) {
    const eye = make("button", "icon");
    eye.type = "button";
    eye.dataset.reveal = "";
    const hide = () => { mask(); setIcon(eye, "eye"); eye.setAttribute("aria-label", `Show ${f.label}`); eye.setAttribute("aria-pressed", "false"); };
    hide();
    eye.hideValue = hide;
    eye.addEventListener("click", async () => {
      if (eye.getAttribute("aria-pressed") === "true") { hide(); return; }
      const mine = view;
      try {
        const shown = await invoke("vault_reveal", { id, key: f.key });
        if (mine !== view || document.hidden) return;
        value.textContent = shown;
        value.className = `${base} revealed`;
        setIcon(eye, "eyeOff");
        eye.setAttribute("aria-label", `Hide ${f.label}`);
        eye.setAttribute("aria-pressed", "true");
      } catch (e) { say(messageOf(e), "error"); await sync(); }
    });
    row.appendChild(eye);
  }
  const copy = make("button", "icon");
  copy.type = "button";
  copy.setAttribute("aria-label", `Copy ${f.label}`);
  setIcon(copy, "copy");
  copy.addEventListener("click", () => copyOut("vault_copy", { id, key: f.key }, f.label, copy));
  row.appendChild(copy);
  return row;
}

async function copyOut(command, args, label, button) {
  const mine = view;
  try {
    await invoke(command, args);
    if (mine !== view) return; // locked or left meanwhile: the label belongs to what was on screen
    if (args.id) remember(args.id);
    if (button) tick(button);
    toast(`${label} copied. Clears in about ${settings.clipboardS} s.`);
  } catch (e) { say(messageOf(e), "error"); await sync(); }
}

function startTotp(id, has, mine) {
  clearInterval(totpTimer);
  $("totp").hidden = !has;
  $("totp-code").textContent = "";
  $("totp-ring").replaceChildren();
  delete $("totp").dataset.level;
  if (!has) return;
  const timer = countdown();
  $("totp-ring").appendChild(timer.el);
  const update = async () => {
    try {
      const now = await invoke("vault_totp", { id });
      if (mine !== view) return;
      $("totp-code").textContent = `${now.code.slice(0, 3)} ${now.code.slice(3)}`;
      $("totp").dataset.level = timer.set(now.remaining, now.period || 30);
    } catch (e) {
      clearInterval(totpTimer);
      if (mine === view) await sync();
    }
  };
  totpTimer = setInterval(update, 1000);
  update();
}

async function backToList() {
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

// ── Google Drive ──

const when = (ms) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
/** The time for today, else the day. */
function shortWhen(ms) {
  const at = new Date(ms);
  return at.toDateString() === new Date().toDateString() ? at.toLocaleTimeString([], { timeStyle: "short" }) : at.toLocaleDateString([], { day: "numeric", month: "short" });
}

/** As Google counts: 1 GB is 1024 MB. Not rounded up to whole gigabytes. */
function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${Number.isInteger(value) ? value : value.toFixed(unit >= 2 ? 2 : 1)} ${units[unit]}`;
}

function drawStrip() {
  const email = drive && drive.cloud && drive.cloud.email;
  const at = refreshedMs ? `Synced ${shortWhen(refreshedMs)}` : "";
  $("sync-sub").textContent = syncing ? "Syncing…" : [syncFailed ? "Not synced just now" : "", at, email].filter(Boolean).join(" · ");
  const days = refreshedMs ? Math.floor((Date.now() - refreshedMs) / 86_400_000) : 0;
  const stale = !syncing && days >= STALE_DAYS;
  $("stale").textContent = stale ? `Last synced ${days} days ago. Changes made since then aren't here.` : "";
  $("stale").hidden = !stale;
}
const STALE_DAYS = 7;

function clearDrive() {
  for (const id of ["drive-avatar", "drive-name", "drive-email", "drive-free", "drive-used", "drive-notiq-size", "drive-notiq-files", "drive-checked"]) $(id).textContent = "";
  $("drive-devices").replaceChildren();
  $("drive-meter-fill").style.width = "";
  for (const id of ["drive-space", "drive-notiq", "drive-pcs"]) $(id).hidden = true;
}

function drawDrive() {
  clearDrive();
  if (!drive) return;
  const cloud = drive.cloud || {};
  const who = cloud.name || cloud.email;
  if (who) $("drive-avatar").textContent = [...who][0].toUpperCase();
  else setIcon($("drive-avatar"), "cloud");
  $("drive-name").textContent = who || "Google Drive";
  $("drive-email").textContent = who ? (cloud.name && cloud.email ? cloud.email : "Connected account")
    : drive.cloud ? "Google didn't say which account this time." : "Refresh to see the account and its storage.";

  const known = (n) => typeof n === "number";
  if (known(cloud.used)) {
    const limited = known(cloud.limit) && cloud.limit > 0;
    $("drive-free").textContent = limited ? `${size(Math.max(0, cloud.limit - cloud.used))} free` : `${size(cloud.used)} used`;
    $("drive-used").textContent = limited ? `${size(cloud.used)} of ${size(cloud.limit)} used` : "Google states no storage limit for this account.";
    $("drive-meter").hidden = !limited;
    if (limited) $("drive-meter-fill").style.width = `${Math.min(100, (cloud.used / cloud.limit) * 100)}%`;
    $("drive-space").hidden = false;
  }
  if (known(cloud.notiqBytes)) {
    $("drive-notiq-size").textContent = size(cloud.notiqBytes);
    $("drive-notiq-files").textContent = `${cloud.notiqFiles} encrypted ${cloud.notiqFiles === 1 ? "file" : "files"}, in a hidden app folder`;
    $("drive-notiq").hidden = false;
  }
  $("drive-devices").replaceChildren(...drive.devices.map((d) => {
    const row = make("div", "row");
    const mark = make("span", "row-icon");
    setIcon(mark, "pc");
    const text = make("span", "row-text");
    text.append(make("span", "row-title", d.name || "Unnamed PC"), make("span", "row-sub", `Last upload ${when(d.writtenMs)}`));
    row.append(mark, text);
    return row;
  }));
  $("drive-pcs").hidden = drive.devices.length === 0;
  $("drive-checked").textContent = `As of the last refresh, ${when(drive.refreshedMs)}.`;
}

async function openDrive() {
  say("");
  closeDisconnect();
  const mine = ++view;
  const status = await invoke("vault_status");
  if (!status.unlocked) { await sync(); return; }
  await loadDrive(mine);
  if (mine !== view) return;
  if (!$("list").hidden) listScroll = window.scrollY;
  const fromSettings = !$("settings").hidden;
  drawDrive();
  screen("drive");
  window.scrollTo(0, 0);
  // One step further in, so Back returns to where this was opened from.
  if (fromSettings || !history.state || history.state.entry !== true) history.pushState({ entry: true, drive: true }, "");
}

// ── disconnecting ──

// The modal is a step of its own in the phone's history, so Back closes it. This is set while that step is taken
// back by the page itself, whose "back" must then do nothing else.
let swallowPop = false;

function openDisconnect() {
  say("");
  $("disconnect-password").value = "";
  // A damaged copy can't be unlocked, so only the lock screen needs to say what to do then.
  $("disconnect-hint").hidden = $("locked").hidden;
  $("disconnect").hidden = false;
  history.pushState({ ...(history.state || {}), modal: true }, "");
}
function closeDisconnect() {
  $("disconnect").hidden = true;
  $("disconnect-password").value = "";
}
/** Closed by the page (Cancel, Escape, done): its history step goes too. */
function dismissDisconnect() {
  closeDisconnect();
  say("");
  if (history.state && history.state.modal) { swallowPop = true; history.back(); }
}

// ── first start ──

/** Step 1 connects Google Drive; step 2, with the account shown, asks for the master password. */
function drawSetup() {
  const done = !!connected;
  $("setup-connect").hidden = done;
  $("setup-unlock").hidden = !done;
  $("setup-lead").textContent = done ? "Google Drive is connected. Unlock your vault to bring it to this phone."
    : "Your vault from Google Drive, to view and copy on this phone.";
  const [first, second] = [$("step-connect"), $("step-unlock")];
  first.toggleAttribute("data-done", done);
  (done ? second : first).setAttribute("aria-current", "step");
  (done ? first : second).removeAttribute("aria-current");
  const who = connected ? connected.name || connected.email : "";
  if (who) $("connected-avatar").textContent = [...who][0].toUpperCase();
  else setIcon($("connected-avatar"), "cloud");
  $("connected-name").textContent = connected ? who || "Google Drive" : "";
  $("connected-email").textContent = connected ? (connected.name && connected.email ? connected.email : "Vault found") : "";
}

// ── settings ──

function applyTheme() {
  const root = document.documentElement;
  if (settings.theme === "system") delete root.dataset.theme; else root.dataset.theme = settings.theme;
  const dark = settings.theme === "dark" || (settings.theme === "system" && !!window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  invoke("vault_bars", { light: !dark }).catch(() => {});
}

async function applyInsets() {
  try {
    const i = await invoke("vault_insets");
    if (!i) return;
    for (const side of ["top", "bottom", "left", "right"]) document.documentElement.style.setProperty(`--${side}`, `${Math.round(i[side])}px`);
  } catch (e) { /* the style sheet's own values stay */ }
}

async function loadSettings() {
  const got = await invoke("vault_settings");
  if (!got) return;
  settings = got.settings;
  fingerprintAvailable = got.fingerprintAvailable;
  leaveLockWatched = got.leaveLockWatched !== false;
  // The warning stays unless the Rust side says this is not a test build.
  const release = got.testBuild === false;
  $("test-build").hidden = release;
  document.documentElement.classList.toggle("release", release);
  $("about-version").textContent = got.version ? `Version ${got.version}` : "";
  applyTheme();
}

function drawSettings() {
  document.querySelectorAll("[data-setting]").forEach((group) => {
    group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(String(settings[group.dataset.setting]) === b.dataset.value)));
    group.querySelectorAll("button").forEach((b) => b.setAttribute("role", "radio"));
  });
  $("set-background").setAttribute("aria-checked", String(settings.lockOnBackground));
  $("set-icons").setAttribute("aria-checked", String(!!settings.siteIcons));
  $("background-note").textContent = leaveLockWatched ? "Another app, home, or screen off"
    : "Android isn't reporting this on this phone. Rely on the time above and lock by hand.";
  $("set-finger").setAttribute("aria-checked", String(fingerprintOn));
  $("set-finger").disabled = !fingerprintOn && !fingerprintAvailable;
  $("finger-note").textContent = fingerprintOn ? "On. A new fingerprint on the phone or a new master password turns it off."
    : fingerprintAvailable ? "Off" : "Add a fingerprint in the phone's settings first";
  $("copy-note").textContent = refreshedMs ? `Encrypted. Last refreshed ${when(refreshedMs)}` : "Encrypted";
  $("settings-drive-sub").textContent = (drive && drive.cloud && drive.cloud.email) || "Account, storage and synced PCs";
}

async function openSettings() {
  say("");
  closeDisconnect(); // a password typed on another screen doesn't wait there
  const mine = ++view;
  try { await loadSettings(); } catch (e) { say(messageOf(e), "error"); return; }
  if (mine !== view) return;
  const status = await invoke("vault_status");
  if (mine !== view) return;
  if (!status.unlocked) { await sync(); return; }
  fingerprintOn = status.fingerprint;
  await loadDrive(mine);
  if (mine !== view) return;
  drawSettings();
  listTab = "settings";
  screen("settings");
  window.scrollTo(0, 0);
  if (!history.state || (history.state.tab !== true && history.state.entry !== true)) history.pushState({ tab: true }, "");
}

async function change(patch) {
  const next = { ...settings, ...patch };
  try {
    await invoke("vault_set_settings", { settings: next });
    settings = next;
    applyTheme();
    say("");
  } catch (e) { say(messageOf(e), "error"); await sync(); }
  drawSettings();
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

// ── fingerprint ──

/** Set while one of Android's fingerprint prompts may be up. */
let fingering = false;
async function withFinger(command, args) {
  fingering = true;
  try { await invoke(command, args); } finally { fingering = false; }
}
const unlockByFinger = () => run("", () => withFinger("vault_fingerprint_unlock"), "", $("finger-unlock"));

/**
 * The app has come to the front: at its start, or on coming back to it. If it is locked and fingerprint unlock is on,
 * the prompt comes up by itself, once. After "Lock", or after it was cancelled, it waits for the button.
 */
async function arrive() {
  await sync();
  if (busy || document.hidden || $("locked").hidden || $("finger-unlock").hidden || !$("disconnect").hidden) return;
  await unlockByFinger();
}
/** Set when the app was really left, not just covered by its own fingerprint prompt. */
let away = false;

function askDeviceGone(ids) {
  ask("A device that was synced before is gone. If you removed it in Notiq on a PC, you can go on. What you see may change: its latest changes may not be in the other copies.",
    "I removed it, go on", () => refresh(async () => { await invoke("vault_accept_removed", { ids }); await refreshed(); }));
}

// `sync`, which runs after every action, sees the new revision and draws the new data.
async function refreshed() { await invoke("vault_refresh", { password: null }); syncFailed = false; }

let spinTimer = null;
function spin(on) {
  clearTimeout(spinTimer);
  syncing = on;
  $("refresh").classList.toggle("spinning", on); // only the refresh arrows turn; the strip says "Syncing…"
  if (!$("list").hidden) drawStrip();
}

/** A refresh with its arrows turning: long enough to be seen even when the answer is instant. */
async function refresh(action, button) {
  if (busy || syncing) return;
  const since = Date.now();
  spin(true);
  await run("", action || refreshed, "Up to date.", button);
  spinTimer = setTimeout(() => spin(false), Math.max(0, 800 - (Date.now() - since)));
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
  run("Downloading your vault…", () => invoke("vault_refresh", { password }), "Your vault is on this phone.", ev.target.querySelector('[type="submit"]'));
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
$("search").addEventListener("input", () => { if (listTab === "codes") drawCodes(); else if (listTab === "recent") drawRecent(); else drawItems(); });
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
  if (!fingerprintOn) { fingerForm($("finger-form").hidden); return; }
  fingerForm(false);
  await run("", async () => { await invoke("vault_fingerprint_disable"); }, "Fingerprint unlock is off.");
});
$("finger-cancel").addEventListener("click", () => fingerForm(false));
$("finger-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const password = take("finger-password");
  run("Waiting for your fingerprint…", async () => { await withFinger("vault_fingerprint_enable", { password }); fingerForm(false); }, "Fingerprint unlock is on.", ev.target.querySelector('[type="submit"]'));
});
$("finger-unlock").addEventListener("click", unlockByFinger);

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
$("totp-copy").addEventListener("click", () => { if (current) copyOut("vault_copy_totp", { id: current }, "2-step code", $("totp-copy")); });
$("confirm-yes").addEventListener("click", () => { const a = confirmAction; closeConfirm(); if (a) a(); });
$("confirm-no").addEventListener("click", closeConfirm);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (!fingering) away = true;
    hideSecrets();
    stopCodes();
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
