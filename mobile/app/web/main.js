// The phone's screens. Rules kept here:
//  * text only ever goes into the page with textContent;
//  * a secret is asked for when "Show" is pressed, and taken off the page again on Hide, on leaving the entry, on
//    locking and when the app goes to the background;
//  * copying never brings the value into this page.
"use strict";

const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);

const ICONS = {
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M9 12l2 2 4-4",
  lock: "M6 11h12a1 1 0 011 1v7a1 1 0 01-1 1H6a1 1 0 01-1-1v-7a1 1 0 011-1z M8 11V8a4 4 0 018 0v3",
  refresh: "M20 11a8 8 0 00-14-5L4 8 M4 4v4h4 M4 13a8 8 0 0014 5l2-2 M20 20v-4h-4",
  search: "M11 18a7 7 0 100-14 7 7 0 000 14z M20 20l-4-4",
  back: "M15 5l-7 7 7 7",
  copy: "M9 9h10v11H9z M5 15V4h10",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7z M12 15a3 3 0 100-6 3 3 0 000 6z",
  eyeOff: "M4 4l16 16 M9.5 5.4A9.6 9.6 0 0112 5c6 0 10 7 10 7a17 17 0 01-3 3.7 M6.2 7.2A17 17 0 002 12s4 7 10 7a9.6 9.6 0 004-.9",
  login: "M12 12a4 4 0 100-8 4 4 0 000 8z M4 21a8 8 0 0116 0",
  card: "M3 6h18v12H3z M3 10h18 M7 15h3",
  ssh: "M4 5h16v14H4z M8 10l3 2-3 2 M13 15h4",
  wifi: "M4 10a12 12 0 0116 0 M7 13.5a8 8 0 0110 0 M10 17a3.5 3.5 0 014 0 M12 20h.01",
  secret: "M15 9a5 5 0 10-4.5 5L12 16h2v2h2v2h4v-4l-6-6a5 5 0 001-1z M7.5 8h.01",
  identity: "M3 5h18v14H3z M9 12a2.5 2.5 0 100-5 2.5 2.5 0 000 5z M5.5 17a3.5 3.5 0 017 0 M15 10h4 M15 14h4",
  codes: "M5 4h14v16H5z M9 9h6 M9 13h6 M9 17h3",
  note: "M6 3h9l4 4v14H6z M14 3v5h5 M9 13h7 M9 17h7",
};

const KINDS = {
  login: ["Login", "Logins"], card: ["Card", "Cards"], ssh: ["Server", "Servers"], wifi: ["Wi-Fi", "Wi-Fi"],
  secret: ["API key", "Keys"], identity: ["Identity", "Identities"], codes: ["Backup codes", "Codes"], note: ["Note", "Notes"],
};
const kindOf = (kind) => (KINDS[kind] ? kind : "note");

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name] || ICONS.note);
  svg.appendChild(path);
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
let filter = "all";
let current = null; // the id of the entry on screen
let busy = false;
let confirmAction = null;
let totpTimer = null;
let revision = null; // the vault data's version that is on screen
/** Goes up whenever what is on screen is thrown away, so a late answer is dropped. */
let view = 0;

// ── messages ──

function say(text, kind) {
  document.querySelectorAll("[data-status]").forEach((el) => { el.textContent = text; el.dataset.kind = kind || ""; });
}
let toastTimer = null;
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 2500);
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

function screen(name) {
  for (const id of ["setup", "locked", "list", "detail"]) $(id).hidden = id !== name;
}

/** Takes everything that came out of the vault off the page. */
function forget() {
  view += 1;
  items = [];
  current = null;
  clearInterval(totpTimer);
  for (const id of ["items", "chips", "fields"]) $(id).replaceChildren();
  for (const id of ["detail-title", "detail-sub", "detail-notice", "detail-updated", "totp-code", "totp-left", "summary"]) $(id).textContent = "";
  $("search").value = "";
  filter = "all";
  revision = null;
  clearTimeout(toastTimer);
  $("toast").textContent = "";
  $("toast").hidden = true;
}

/** Shows the screen that fits the vault's state. */
async function sync() {
  const status = await invoke("vault_status");
  if (!status.unlocked) {
    if (!$("list").hidden || !$("detail").hidden) forget();
    screen(status.hasCopy ? "locked" : "setup");
    if (status.waitS > 0) say(`Too many wrong passwords. Try again in ${status.waitS} s.`, "error");
    return;
  }
  const showing = !$("list").hidden || !$("detail").hidden;
  if (showing && status.revision === revision) return;
  revision = status.revision;
  // The data changed under an open screen (refreshed, or something expired): what is shown is drawn again.
  if (showing) { $("fields").replaceChildren(); clearInterval(totpTimer); }
  await openList(status.summary);
}

async function openList(summary) {
  const mine = ++view;
  const found = await invoke("vault_items");
  if (mine !== view) return;
  items = found;
  current = null;
  if (summary) {
    const when = new Date(summary.refreshedMs).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    $("summary").textContent = `${items.length} ${items.length === 1 ? "item" : "items"} · refreshed ${when}`;
  }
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
    b.addEventListener("click", () => { filter = key; drawChips(); drawItems(); });
    return b;
  });
  $("chips").replaceChildren(...(order.length > 1 ? chips : []));
}

function drawItems() {
  const words = $("search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((i) => (filter === "all" || kindOf(i.kind) === filter) && words.every((w) => i.search.includes(w)));
  $("items").replaceChildren(...shown.map((i) => {
    const li = make("li");
    const row = make("button", "item");
    row.type = "button";
    const badge = make("span", "badge");
    badge.appendChild(icon(kindOf(i.kind)));
    const text = make("span", "item-text");
    text.appendChild(make("span", "item-title", i.title));
    const sub = [i.subtitle, i.folder].filter(Boolean).join(" · ") || KINDS[kindOf(i.kind)][0];
    text.appendChild(make("span", "item-sub", sub));
    row.append(badge, text);
    if (i.hasTotp) row.appendChild(make("span", "tag", "2-step"));
    row.addEventListener("click", () => openEntry(i.id));
    li.appendChild(row);
    return li;
  }));
  $("empty").hidden = shown.length > 0;
  $("empty").textContent = items.length === 0 ? "This vault has nothing in it yet." : "Nothing matches.";
}

async function openEntry(id) {
  const mine = ++view;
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
        value.className = base;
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
  copy.addEventListener("click", () => copyOut("vault_copy", { id, key: f.key }, f.label));
  row.appendChild(copy);
  return row;
}

async function copyOut(command, args, label) {
  const mine = view;
  try {
    await invoke(command, args);
    if (mine !== view) return; // locked or left meanwhile: the label belongs to what was on screen
    toast(`${label} copied. It is cleared from the clipboard after about 30 s.`);
  } catch (e) { say(messageOf(e), "error"); await sync(); }
}

function startTotp(id, has, mine) {
  clearInterval(totpTimer);
  $("totp").hidden = !has;
  $("totp-code").textContent = "";
  $("totp-left").textContent = "";
  if (!has) return;
  const tick = async () => {
    try {
      const now = await invoke("vault_totp", { id });
      if (mine !== view) return;
      $("totp-code").textContent = `${now.code.slice(0, 3)} ${now.code.slice(3)}`;
      $("totp-left").textContent = `new code in ${now.remaining} s`;
    } catch (e) {
      clearInterval(totpTimer);
      if (mine === view) await sync();
    }
  };
  totpTimer = setInterval(tick, 1000);
  tick();
}

async function backToList() {
  view += 1;
  current = null;
  clearInterval(totpTimer);
  $("fields").replaceChildren();
  $("totp-code").textContent = "";
  say("");
  const status = await invoke("vault_status");
  if (!status.unlocked) { await sync(); return; }
  screen("list");
}

function hideSecrets() {
  document.querySelectorAll("[data-reveal]").forEach((eye) => eye.hideValue());
}

// ── actions ──

/** Runs one action at a time and shows what it ended in. */
async function run(working, action, done) {
  if (busy) return;
  busy = true;
  closeConfirm();
  say(working);
  const off = [...document.querySelectorAll("form button, #refresh")];
  off.forEach((b) => { b.disabled = true; });
  try {
    await action();
    say("");
    if (done) toast(done);
  } catch (e) {
    say(messageOf(e), "error");
    if (e && e.code === "deviceGone") {
      const ids = e.ids;
      ask("A device that was synced before is gone. If you removed it in Notiq on a PC, you can go on. What you see may change: its latest changes may not be in the other copies.",
        "I removed it, go on", () => run("Refreshing…", async () => { await invoke("vault_accept_removed", { ids }); await refreshed(); }, "Refreshed."));
    }
  } finally {
    busy = false;
    off.forEach((b) => { b.disabled = false; });
    await sync();
  }
}

// `sync`, which runs after every action, sees the new revision and draws the new data.
async function refreshed() { await invoke("vault_refresh", { password: null }); }

/** Takes the password out of its field, so it doesn't stay on the screen. */
function take(id) { const v = $(id).value; $(id).value = ""; return v; }

$("setup-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const password = take("setup-password");
  run("Downloading…", () => invoke("vault_refresh", { password }), "Downloaded.");
});
$("unlock-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const password = take("unlock-password");
  run("Unlocking…", () => invoke("vault_unlock", { password }), "");
});
const removeForm = (open) => { $("remove-form").hidden = !open; $("remove-open").hidden = open; $("remove-password").value = ""; };
$("remove-open").addEventListener("click", () => removeForm(true));
$("remove-cancel").addEventListener("click", () => removeForm(false));
$("remove-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const password = take("remove-password") || null;
  run("Removing…", async () => { await invoke("vault_remove_copy", { password }); removeForm(false); }, "Removed from this phone.");
});

$("refresh").addEventListener("click", () => run("Refreshing…", refreshed, "Refreshed."));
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
$("back").addEventListener("click", () => { if (history.state && history.state.entry) history.back(); else backToList(); });
window.addEventListener("popstate", () => { if (!$("detail").hidden) backToList(); });
$("totp-copy").addEventListener("click", () => { if (current) copyOut("vault_copy_totp", { id: current }, "2-step code"); });
$("confirm-yes").addEventListener("click", () => { const a = confirmAction; closeConfirm(); if (a) a(); });
$("confirm-no").addEventListener("click", closeConfirm);
document.addEventListener("visibilitychange", () => { if (document.hidden) hideSecrets(); else if (!busy) sync(); });

setInterval(() => { if (!busy) sync(); }, 15000);
sync();
