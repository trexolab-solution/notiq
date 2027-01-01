"use strict";

async function openList(summary) {
  const mine = ++view;
  const [found] = await Promise.all([invoke("vault_items"), loadDrive(mine)]);
  if (mine !== view) return;
  items = found;
  current = null;
  $("summary").textContent = `${items.length} ${items.length === 1 ? "item" : "items"}`;
  drawStrip();
  drawChips();
  // The first-start steps stay up; the list is drawn behind them.
  if ($("onboard").hidden) screen("list");
  drawTabs();
  drawAutofillSetup();
  // Set up elsewhere since last looked: not waited for. An unfinished first start goes on where it was.
  loadSettings().then(() => { drawAutofillSetup(); reviewBattery(); if (kept(PENDING_KEY) && inside() && $("onboard").hidden && !$("list").hidden) onboard("autofill"); }, () => {});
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
    const b = make("button", "", tr(label));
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
    if (site) {
      if (!sites.has(site)) sites.set(site, []);
      sites.get(site).push(i);
    }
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

function drawItems(limit = 150) {
  const words = $("search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const ofKind = (i) => filter === "all" || (filter === "passkey" ? !!i.hasPasskey : kindOf(i.kind) === filter);
  const shown = items.filter((i) => ofKind(i) && words.every((w) => i.search.includes(w)));
  const narrowed = words.length > 0 || filter !== "all";
  const rows = [];
  // Favourites are a shortcut: they also stay where they are in the folders. (Not while searching: no doubles.)
  const starred = narrowed ? [] : shown.filter((i) => i.starred);
  if (starred.length) rows.push(...shortcutRows(starred, "stars", "Favourites"), make("li", "section-title", tr("All items")));
  const page = narrowed ? shown.slice(0, limit) : shown;
  rows.push(...drawLevel(treeOf(page), "", narrowed));
  if (page.length < shown.length) {
    const more = make("li", "section-title");
    const button = make("button", "plain", tr("Show more") + " · " + (shown.length - page.length));
    button.onclick = () => drawItems(limit + 150);
    more.append(button);
    rows.push(more);
  }
  rows.forEach((li, n) => li.style.setProperty("--i", String(Math.min(n, 10))));
  $("items").replaceChildren(...rows);
  drawHomeRecent(narrowed);
  $("empty").hidden = shown.length > 0;
  $("empty").textContent = items.length === 0 ? "This vault has nothing in it yet." : tr("Nothing matches.");
}

/** The last two things used, above everything else. Not while searching or filtering. */
function drawHomeRecent(narrowed) {
  const used = narrowed ? [] : recentUses().map((u) => items.find((i) => i.id === u.id)).filter(Boolean).slice(0, 2);
  $("home-recent").replaceChildren(...(used.length ? [...shortcutRows(used, "recent", "Recently used"), ...($("items").querySelector(".section-title") ? [] : [make("li", "section-title", tr("All items"))])] : []));
  $("home-recent").hidden = used.length === 0 || listTab !== "home";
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
  const url = d.kind === "login" && d.fields.find(f => f.key === "url" && !f.secret)?.value;
  $("website").hidden = true;
  if (url) {
    try {
      const site = new URL(url);
      if (site.protocol === "https:" && !site.username && !site.password) {
        $("website").textContent = tr("Open website") + " · " + site.hostname;
        $("website").hidden = false;
      }
    } catch { /* malformed addresses stay plain text */ }
  }
  stopCodes();
  drawPasskeys(d.passkeys || []);
  $("detail-badge").replaceChildren(badgeOf(items.find((i) => i.id === id) || { kind: d.kind, title: d.title }));
  $("detail-title").textContent = d.title;
  $("detail-sub").textContent = [KINDS[kindOf(d.kind)][0], d.folder].filter(Boolean).join(" · ");
  $("detail-notice").textContent = d.notice || "";
  $("detail-notice").hidden = !d.notice;
  hideSecrets();
  $("fields").replaceChildren(...d.fields.map((f) => drawField(id, f)));
  const quick = d.kind === "login" ? ["username", "password"].map((key) => d.fields.find((f) => f.key === key)).filter(Boolean) : [];
  $("quick").replaceChildren(...quick.map((f) => {
    const b = make("button");
    b.type = "button";
    b.append(icon("copy"), make("span", "", tr("Copy " + f.label.toLowerCase())));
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

function shortcutRow(i) {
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
    return li;
}

function shortcutRows(list, key, title) {
  const collapsed = kept("fold." + key);
  const heading = make("li", "section-title fold");
  const toggle = make("button", "", tr(title) + " (" + list.length + ")");
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.onclick = () => { keep("fold." + key, !collapsed); drawItems(); };
  heading.append(toggle);
  return [heading, ...(collapsed ? [] : list.map(shortcutRow))];
}

function drawRecent() {
  const words = $("search").value.toLowerCase().split(/\s+/).filter(Boolean);
  const today = new Date().toDateString();
  const rows = [];
  let heading = "";
  for (const use of recentUses()) {
    const i = items.find((x) => x.id === use.id);
    if (!i || !words.every((w) => i.search.includes(w))) continue;
    const group = new Date(use.at).toDateString() === today ? "Today" : "Earlier";
    if (group !== heading) { heading = group; rows.push(make("li", "section-title", tr(group))); }
    rows.push(shortcutRow(i));
  }
  $("recent").replaceChildren(...rows);
  $("empty").hidden = rows.length > 0;
  $("empty").textContent = words.length ? tr("Nothing matches.") : "What you open or copy shows up here.";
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
    let expiry, request = 0;
    const hide = () => { request++; clearTimeout(expiry); mask(); setIcon(eye, "eye"); eye.setAttribute("aria-label", `Show ${f.label}`); eye.setAttribute("aria-pressed", "false"); };
    hide();
    eye.hideValue = hide;
    eye.addEventListener("click", async () => {
      if (eye.getAttribute("aria-pressed") === "true") { hide(); return; }
      const mine = view;
      const attempt = ++request;
      try {
        const shown = await invoke("vault_reveal", { id, key: f.key });
        if (mine !== view || document.hidden || attempt !== request) return;
        clearTimeout(expiry);
        expiry = setTimeout(hide, revealSeconds() * 1000);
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
    toast(`${label} copied. Clear requested after ${settings.clipboardS} s.`);
  } catch (e) { say(messageOf(e), "error"); await sync(); }
}
