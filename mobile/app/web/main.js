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
let settings = { autoLockS: 60, lockOnBackground: true, clipboardS: 30, theme: "system" };
let fingerprintAvailable = false;
let leaveLockWatched = true;
let fingerprintOn = false;
let refreshedMs = 0;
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
}

/** Takes everything that came out of the vault off the page. */
function forget() {
  view += 1;
  items = [];
  current = null;
  clearInterval(totpTimer);
  drive = null;
  listScroll = 0;
  opened.clear();
  clearDrive();
  closeDisconnect();
  for (const id of ["items", "chips", "fields", "quick"]) $(id).replaceChildren();
  $("quick").hidden = true;
  $("finger-form").hidden = true;
  $("finger-password").value = "";
  for (const id of ["detail-title", "detail-sub", "detail-notice", "detail-updated", "totp-code", "totp-left", "summary", "sync-sub", "settings-drive-sub"]) $(id).textContent = "";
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
    revision = status.revision;
    const mine = view;
    await loadDrive(mine);
    if (mine === view) { drawSettings(); drawDrive(); }
    return;
  }
  revision = status.revision;
  // The data changed under an open screen (refreshed, or something expired): what is shown is drawn again.
  if (showing) { $("fields").replaceChildren(); clearInterval(totpTimer); }
  await openList(status.summary);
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
}

function drawChips() {
  const present = [...new Set(items.map((i) => kindOf(i.kind)))];
  const order = Object.keys(KINDS).filter((k) => present.includes(k));
  if (filter !== "all" && !order.includes(filter)) filter = "all";
  const chips = [["all", "All"], ...order.map((k) => [k, KINDS[k][1]])].map(([key, label]) => {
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
  $("chips").replaceChildren(...(order.length > 1 ? chips : []));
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
    entries.push(drawBranch({ id: `s:${path}/${site}`, mark, name: site, note: { text: `${members.length} logins` }, forced, children: { rows: () => members.map((m) => drawRow(m)) } }));
  }
  return [...folders, ...entries];
}

function drawItems() {
  const words = $("search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((i) => (filter === "all" || kindOf(i.kind) === filter) && words.every((w) => i.search.includes(w)));
  const narrowed = words.length > 0 || filter !== "all";
  const rows = [];
  // Favourites are a shortcut: they also stay where they are in the folders. (Not while searching: no doubles.)
  const starred = narrowed ? [] : shown.filter((i) => i.starred);
  if (starred.length) {
    rows.push(make("li", "section-title", "Favourites"), ...starred.map((i) => drawRow(i, true)), make("li", "section-title", "All items"));
  }
  rows.push(...drawLevel(treeOf(shown), "", narrowed));
  rows.forEach((li, n) => li.style.setProperty("--i", String(Math.min(n, 10))));
  $("items").replaceChildren(...rows);
  $("empty").hidden = shown.length > 0;
  $("empty").textContent = items.length === 0 ? "This vault has nothing in it yet." : "Nothing matches.";
}

function drawRow(i, withFolder) {
    const li = make("li");
    const row = make("button", "item");
    row.type = "button";
    const badge = make("span", "badge");
    badge.dataset.kind = kindOf(i.kind);
    badge.appendChild(icon(kindOf(i.kind)));
    const text = make("span", "item-text");
    text.appendChild(make("span", "item-title", i.title));
    // Inside the folders the folder's name is already above the row.
    const sub = [i.subtitle, withFolder ? i.folder : ""].filter(Boolean).join(" · ") || KINDS[kindOf(i.kind)][0];
    text.appendChild(make("span", "item-sub", sub));
    row.append(badge, text);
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
  // So that the phone's Back button comes back to the list.
  if (!history.state || history.state.entry !== true) history.pushState({ entry: true }, "");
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
    tick(button);
    toast(`${label} copied. Clears in about ${settings.clipboardS} s.`);
  } catch (e) { say(messageOf(e), "error"); await sync(); }
}

function startTotp(id, has, mine) {
  clearInterval(totpTimer);
  $("totp").hidden = !has;
  $("totp-code").textContent = "";
  $("totp-left").textContent = "";
  $("totp-bar").style.transform = "scaleX(0)";
  $("totp").classList.remove("low");
  if (!has) return;
  const update = async () => {
    try {
      const now = await invoke("vault_totp", { id });
      if (mine !== view) return;
      $("totp-code").textContent = `${now.code.slice(0, 3)} ${now.code.slice(3)}`;
      $("totp-left").textContent = `New code in ${now.remaining} s`;
      // The bar heads for where it will be a second from now, so it moves without steps.
      $("totp-bar").style.transform = `scaleX(${Math.max(0, now.remaining - 1) / (now.period || 30)})`;
      $("totp").classList.toggle("low", now.remaining <= 5);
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
  closeDisconnect();
  say("");
  const status = await invoke("vault_status");
  if (mine !== view) return;
  if (!status.unlocked) { await sync(); return; }
  // The data may have changed while another screen was up.
  if (status.revision !== revision) { revision = status.revision; await openList(status.summary); return; }
  drawStrip();
  screen("list");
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
  $("sync-sub").textContent = syncing ? "Syncing…" : [at, email].filter(Boolean).join(" · ");
}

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
  applyTheme();
}

function drawSettings() {
  document.querySelectorAll("[data-setting]").forEach((group) => {
    group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(String(settings[group.dataset.setting]) === b.dataset.value)));
    group.querySelectorAll("button").forEach((b) => b.setAttribute("role", "radio"));
  });
  $("set-background").setAttribute("aria-checked", String(settings.lockOnBackground));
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
  screen("settings");
  window.scrollTo(0, 0);
  if (!history.state || history.state.entry !== true) history.pushState({ entry: true }, "");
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
    if (e && e.code === "deviceGone") {
      const ids = e.ids;
      ask("A device that was synced before is gone. If you removed it in Notiq on a PC, you can go on. What you see may change: its latest changes may not be in the other copies.",
        "I removed it, go on", () => refresh(async () => { await invoke("vault_accept_removed", { ids }); await refreshed(); }));
    }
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

// `sync`, which runs after every action, sees the new revision and draws the new data.
async function refreshed() { await invoke("vault_refresh", { password: null }); }

let spinTimer = null;
function spin(on) {
  clearTimeout(spinTimer);
  syncing = on;
  $("refresh").classList.toggle("spinning", on); // only the refresh arrows turn; the strip says "Syncing…"
  if (!$("list").hidden) drawStrip();
}

/** A refresh with its arrows turning: long enough to be seen even when the answer is instant. */
async function refresh(action, button) {
  if (busy) return;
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
  run("", async () => { await invoke("vault_remove_copy", { password }); dismissDisconnect(); }, "Google Drive is disconnected.", ev.target.querySelector('[type="submit"]'));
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
$("search").addEventListener("input", drawItems);
const goBack = () => { if (history.state && history.state.entry) history.back(); else backToList(); };
$("back").addEventListener("click", goBack);
$("settings-back").addEventListener("click", goBack);
$("drive-back").addEventListener("click", goBack);
window.addEventListener("popstate", () => {
  if (swallowPop) { swallowPop = false; return; }
  if (!$("disconnect").hidden) { closeDisconnect(); say(""); return; }
  // From the Drive screen, one step back may still be inside: that was Settings.
  if (!$("drive").hidden && history.state && history.state.entry && !history.state.drive) openSettings();
  else if (!$("detail").hidden || !$("settings").hidden || !$("drive").hidden) backToList();
});
$("open-settings").addEventListener("click", openSettings);
document.querySelectorAll("[data-setting]").forEach((group) => group.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
  const key = group.dataset.setting;
  change({ [key]: key === "theme" ? b.dataset.value : Number(b.dataset.value) });
})));
$("set-background").addEventListener("click", () => change({ lockOnBackground: !settings.lockOnBackground }));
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
    if (away) { away = false; arrive(); } else sync();
  }
});

// Also while something is running: a lock that happens meanwhile must reach the page.
setInterval(() => { sync(); }, 5000);
applyInsets();
setTimeout(applyInsets, 800);
loadSettings().catch(() => {}).then(arrive);
