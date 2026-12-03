// Notiq Autofill — passkeys (experimental), the bridge. Runs in the extension's isolated world of every frame
// at document_start, only while the passkey setting is on (registered by background.js next to passkey-page.js).
//
// It accepts narrow message shapes from its own window only (posted by passkey-page.js):
// * {tag, dir:"req", id, kind:"create"|"get", options}: needs a recent user gesture (so a page can't make Notiq
//   ask on load); the plain request data goes to the background. The background takes the origin from the
//   frame's real URL, never from here.
// * {tag, dir:"req", id, kind:"caps"}: "would Notiq take a passkey request here?" (no gesture, no data; the
//   background decides with the same checks a request gets). Used for isUserVerifyingPlatformAuthenticatorAvailable.
// * {tag, dir:"abort", id}: the page aborted a request this bridge forwarded. The background cancels its own
//   record for this tab and frame (it never trusts the id beyond matching it).
// Every request is acked at once ({dir:"ack"}) so the page knows the bridge is there. Every answer goes back to
// this same window; anything unexpected means "fallback" (use the browser's dialog).
(() => {
  "use strict";
  if (globalThis.__notiqPasskeyBridge) return;
  globalThis.__notiqPasskeyBridge = true;
  const TAG = "notiq-passkey";
  const MAX_MESSAGE = 32 * 1024;
  const ID = /^(create|get|caps)-[A-Za-z0-9-]{1,64}$/;
  const forwarded = new Set(); // ids of create/get requests waiting for the background

  function size(v) {
    try { return JSON.stringify(v).length; } catch { return Infinity; }
  }

  window.addEventListener("message", (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data;
    if (!d || typeof d !== "object" || d.tag !== TAG) return;
    if (typeof d.id !== "string" || !ID.test(d.id)) return;
    if (d.dir === "abort") {
      if (!forwarded.delete(d.id)) return;
      try { chrome.runtime.sendMessage({ type: "passkey_abort", id: d.id }, () => void chrome.runtime.lastError); } catch { /* gone */ }
      return;
    }
    if (d.dir !== "req") return;
    const respond = (payload) => window.postMessage({ ...payload, tag: TAG, dir: "res", id: d.id }, location.origin);
    window.postMessage({ tag: TAG, dir: "ack", id: d.id }, location.origin);
    if (d.kind === "caps" && d.id.startsWith("caps-")) {
      try {
        chrome.runtime.sendMessage({ type: "passkey_caps", ancestors: ancestors() }, (res) => {
          const ok = !chrome.runtime.lastError && !!res && res.available === true;
          respond({ ok: true, available: ok });
        });
      } catch {
        respond({ ok: true, available: false });
      }
      return;
    }
    if ((d.kind !== "create" && d.kind !== "get") || !d.id.startsWith(`${d.kind}-`)
      || !d.options || typeof d.options !== "object" || size(d.options) > MAX_MESSAGE) {
      respond({ fallback: true });
      return;
    }
    // Only right after a real click or key press on this page (this world's view can't be faked by the page).
    const ua = navigator.userActivation;
    if (!ua || ua.isActive !== true) { respond({ fallback: true }); return; }
    try {
      forwarded.add(d.id);
      chrome.runtime.sendMessage({ type: "passkey", kind: d.kind, id: d.id, options: d.options, ancestors: ancestors() }, (res) => {
        forwarded.delete(d.id);
        if (chrome.runtime.lastError || !res || typeof res !== "object") { respond({ fallback: true }); return; }
        if (res.ok === true && res.credential && typeof res.credential === "object") respond({ ok: true, credential: res.credential });
        else if (res.error === "excluded" && d.kind === "create") respond({ error: "excluded" });
        else respond({ fallback: true });
      });
    } catch {
      forwarded.delete(d.id);
      respond({ fallback: true }); // the extension was reloaded: this page's bridge is gone
    }
  });

  function ancestors() {
    try { return location.ancestorOrigins ? [...location.ancestorOrigins] : null; } catch { return null; }
  }
})();
