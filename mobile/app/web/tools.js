"use strict";
let searchTimer, generatedTimer, pendingCopy;

function revealSeconds() {
  const n = Number($("reveal-time").value);
  return [5, 15, 30, 60].includes(n) ? n : 15;
}
function clearGenerated() {
  clearTimeout(generatedTimer);
  $("generated").textContent = "";
  $("generated").hidden = $("copy-generated").hidden = true;
}
function clearTools() {
  clearGenerated();
  $("verify-form").hidden = true;
  $("verify-password").value = "";
  $("health").replaceChildren();
}
function generatePassword(length) {
  if (!Number.isInteger(length) || length < 16 || length > 64) throw new RangeError();
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), n => alphabet[n & 63]).join("");
}
function drawTools() {
  $("verify").disabled = !fingerprintOn && !settings.verifySecrets;
  $("verify").setAttribute("aria-checked", String(!!settings.verifySecrets));
  $("test-fill").disabled = !autofillOn;
  $("diagnostics").textContent = [
    tr(autofillOn ? "Android enabled" : "Android disabled"),
    tr(autofillChromeOff ? "Chrome needs setup" : "No Chrome warning"),
    autofillBackground ? tr(kept(BACKGROUND_KEY) ? "Battery settings confirmed" : "Review battery settings") : ""
  ].filter(Boolean).join(" · ");
}
function reviewBattery() {
  if (!inside() || document.hidden || !kept("batteryReview")) return;
  keep("batteryReview", false);
  if (autofillBackground) ask(tr("Did you enable Autostart and remove battery restrictions?"), tr("Yes, done"), () => {
    keep(BACKGROUND_KEY, true);
    lookAgain();
  });
}
function failureReason(e) {
  return tr(({offline: "Offline", signIn: "Sign in again", busy: "Sync busy", cancelled: "Sync cancelled"})[e?.code] || e?.message || "Sync failed");
}
function cancelPendingCopy() {
  clearTimeout(pendingCopy);
  pendingCopy = null;
}
async function copyCode(id, button) {
  cancelPendingCopy();
  const mine = view;
  const active = () => mine === view && !document.hidden && button.isConnected &&
    (current === id || (listTab === "codes" && !$("list").hidden));
  const copy = () => { if (active()) copyOut("vault_copy_totp", { id }, tr("2-step code"), null); };
  try {
    const now = await invoke("vault_totp", { id });
    if (!active()) return;
    if (now.remaining > 5) return copy();
    const due = Date.now() + now.remaining * 1000;
    ask(tr("This code expires soon. Wait for the next one?"), tr("Copy next code"), () => {
      toast(tr("Waiting for the next code…"));
      pendingCopy = setTimeout(copy, Math.max(0, due - Date.now()) + 100);
    });
    $("confirm-now").hidden = false;
    $("confirm-now").onclick = () => { closeConfirm(); copy(); };
  } catch (e) { if (active()) { say(messageOf(e), "error"); await sync(); } }
}
function initTools() {
  initLanguage();
  try { $("reveal-time").value = localStorage.getItem("revealTime") || "15"; } catch {}
  $("reveal-time").onchange = () => { try { localStorage.setItem("revealTime", String(revealSeconds())); } catch {} };
  $("verify").onclick = () => {
    if (!settings.verifySecrets) return change({ verifySecrets: true });
    $("verify-form").hidden = !$("verify-form").hidden;
    $("verify-password").value = "";
  };
  $("verify-form").onsubmit = async event => {
    event.preventDefault();
    await change({ verifySecrets: false }, take("verify-password"));
    if (!settings.verifySecrets) $("verify-form").hidden = true;
  };
  $("website").onclick = () => invoke("vault_open_site", {id: current}).catch(e => say(messageOf(e), "error"));
  $("test-fill").onclick = () => invoke("vault_test_fill").catch(e => say(messageOf(e), "error"));
  $("generate").onclick = () => {
    clearGenerated();
    $("generated").textContent = generatePassword(Number($("length").value));
    $("generated").hidden = $("copy-generated").hidden = false;
    generatedTimer = setTimeout(clearGenerated, revealSeconds() * 1000);
  };
  $("copy-generated").onclick = () => {
    const value = $("generated").textContent;
    clearGenerated();
    if (value) copyOut("vault_generate_copy", {value}, tr("Password"), null);
  };
  $("check-health").onclick = async () => {
    const mine = view;
    try {
      const counts = await invoke("vault_health");
      if (mine !== view || document.hidden) return;
      $("health").replaceChildren(...["Logins", "Without a saved code", "Passwords under 12 characters", "Logins sharing passwords"].map((label, n) => {
        const line = make("p", "", tr(label));
        line.append(make("strong", "", counts[n]));
        return line;
      }));
    } catch (e) { say(messageOf(e), "error"); await sync(); }
  };
  const search = () => {
    if ($("list").hidden) return;
    if (listTab === "codes") drawCodes(); else if (listTab === "recent") drawRecent(); else drawItems();
  };
  $("search").oninput = () => {
    clearTimeout(searchTimer);
    $("clear-search").hidden = !$("search").value;
    if (items.length > 150 && $("search").value) searchTimer = setTimeout(search, 140);
    else search();
  };
  $("clear-search").onclick = () => { $("search").value = ""; $("search").oninput(); $("search").focus(); };
  window.addEventListener("offline", () => { if (inside()) drawStrip(); });
  window.addEventListener("online", () => { if (inside()) { drawStrip(); autoSync(); } });
  let start;
  const reset = () => { start = null; $("pull").hidden = true; };
  $("list").addEventListener("touchstart", e => {
    reset();
    if (!window.scrollY && e.touches.length === 1 && !e.target.closest("input,.chips")) start = e.touches[0];
  }, {passive:true});
  $("list").addEventListener("touchmove", e => {
    if (!start) return;
    const dy = e.touches[0].clientY - start.clientY;
    if (window.scrollY || e.touches.length !== 1 || Math.abs(e.touches[0].clientX - start.clientX) > 48) return reset();
    $("pull").hidden = dy < 88;
    $("pull").textContent = tr("Release to sync");
  }, {passive:true});
  $("list").addEventListener("touchend", () => {
    if (start && !$("pull").hidden && !$("list").hidden) refresh();
    reset();
  });
  $("list").addEventListener("touchcancel", reset);
}
