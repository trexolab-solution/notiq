"use strict";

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
  if (showing) { hideSecrets(); $("fields").replaceChildren(); clearInterval(totpTimer); }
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
  syncReason = failure ? failureReason(failure) : "";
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
  const problem = navigator.onLine === false ? tr("Offline") : syncFailed ? syncReason || tr("Sync failed") : "";
  $("sync-strip").dataset.error = String(!!problem);
  const at = refreshedMs ? tr("Synced") + " " + shortWhen(refreshedMs) : "";
  $("sync-sub").textContent = syncing ? tr("Syncing…") : [problem, at, email].filter(Boolean).join(" · ");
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


function askDeviceGone(ids) {
  ask("A device that was synced before is gone. If you removed it in Notiq on a PC, you can go on. What you see may change: its latest changes may not be in the other copies.",
    "I removed it, go on", () => refresh(async () => { await invoke("vault_accept_removed", { ids }); await refreshed(); }));
}

// `sync`, which runs after every action, sees the new revision and draws the new data.
async function refreshed() {
  const session = sessions;
  try {
    await invoke("vault_refresh", { password: null });
    if (session === sessions) { syncFailed = false; syncReason = ""; }
  } catch (e) {
    if (session === sessions) { syncFailed = true; syncReason = failureReason(e); }
    throw e;
  }
}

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
