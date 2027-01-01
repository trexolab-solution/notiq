"use strict";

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
