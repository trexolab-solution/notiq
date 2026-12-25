// Notiq Autofill popup — the Codes tab: this extension's own 2-step codes, kept apart from the vault (popupkit.js
// has the pure part). Off until the user turns it on ("codesOn" in chrome.storage.local). Each code is kept only as a
// blob sealed by the app (never in the vault, never synced); the app opens them while the vault is unlocked and sends
// only the codes with the seconds left. The list lives only in this popup's memory. A code is fetched again when it
// runs out. Add one with "Scan QR" (a QR code on the page) or "Add key" (a typed key). Settings → "Open the popup on"
// can make this the tab the popup opens on.
(() => {
  "use strict";
  const NP = globalThis.NotiqPopup;
  const $ = (id) => document.getElementById(id);
  const viewEl = $("viewCodes");
  if (!NP || !viewEl || !NP.validCodes) return;

  const el = {
    off: $("codesOff"), enable: $("codesEnable"), filter: $("codeFilter"), list: $("codeList"), count: $("codesCount"),
    empty: $("codesEmpty"), state: $("codesState"), action: $("codesAction"), actionText: $("codesActionText"), msg: $("codesMsg"),
    on: $("codesOn"), start: $("startTab"), scan: $("codeScan"),
    add: $("codeAdd"), where: $("whereBox"), whereHere: $("whereHere"), whereVault: $("whereVault"), form: $("codeForm"), name: $("codeName"), key: $("codeKey"), digits: $("codeDigits"), period: $("codePeriod"), algo: $("codeAlgo"),
    formCancel: $("codeFormCancel"), formSave: $("codeFormSave"),
    seedBox: $("seedBox"), seedText: $("seedText"), seedCopy: $("seedCopy"), seedClose: $("seedClose"), seedTitle: $("seedTitle"),
  };
  const TEXT = {
    locked: "Your vault is locked. Unlock it to see your codes.",
    app_not_running: "Notiq isn't running. Open the app on this computer, then try again.",
    no_host: "Notiq isn't set up for this browser yet. Start the Notiq app once, then restart the browser.",
    incognito_off: "Notiq is off in private windows. Turn it on in the extension's details to use it here.",
    rate_limited: "Too many requests. Wait a moment, then try again.",
    unknown_op: "This needs a newer Notiq app. Update Notiq, then try again.",
    empty: "No codes yet. Scan a QR code on a site's page, or add a key.",
    gone: "That code is already gone.",
    unreadable: "That code can't be opened with this vault.",
  };
  const errText = (e) => NP.scanText({ error: e }).text || TEXT[e] || TEXT.app_not_running;
  const R = 15, CIRC = 2 * Math.PI * R;

  let enabled = false;
  let codes = [];       // validated rows, each with `until` (ms when its code runs out)
  let badIds = [];      // codes this vault can't open (made with another vault)
  let host = "";
  let tick = 0, fetching = false, refetchAt = 0, msgTimer = 0;

  const say = (text, cls = "") => {
    clearTimeout(msgTimer);
    el.msg.className = cls;
    el.msg.textContent = text;
    if (text && cls === "ok") msgTimer = setTimeout(() => { el.msg.textContent = ""; }, 2500);
  };
  function state(kind, text, action) {
    el.empty.hidden = !kind;
    if (!kind) return;
    el.empty.dataset.kind = kind;
    el.state.textContent = text || "";
    el.action.hidden = !action;
    if (action) el.actionText.textContent = action === "unlock" ? "Unlock" : "Try again";
    el.action.dataset.action = action || "";
  }

  function ring(row) {
    const box = document.createElement("span");
    box.className = "ring";
    box.setAttribute("aria-hidden", "true");
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 34 34");
    for (const cls of ["bg", "fg"]) {
      const c = document.createElementNS(ns, "circle");
      c.setAttribute("class", cls);
      c.setAttribute("cx", "17"); c.setAttribute("cy", "17"); c.setAttribute("r", String(R));
      if (cls === "fg") c.setAttribute("stroke-dasharray", String(CIRC));
      svg.appendChild(c);
    }
    const b = document.createElement("b");
    box.append(svg, b);
    row.appendChild(box);
  }

  const ICONS = {
    seed: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9"/><path d="m16 7 3 3"/>',
    remove: '<path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>',
  };
  function actionButton(kind, id, label) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "code-act";
    b.dataset.act = kind;
    b.dataset.id = id;
    b.title = label;
    b.setAttribute("aria-label", label);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    for (const [k, v] of [["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "2"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"], ["aria-hidden", "true"]]) svg.setAttribute(k, v);
    svg.innerHTML = ICONS[kind];
    b.appendChild(svg);
    return b;
  }

  function render() {
    const shown = NP.filterCodes(codes, el.filter.value, host);
    el.list.textContent = "";
    el.filter.hidden = codes.length < 4;
    el.count.textContent = codes.length ? (shown.length === codes.length ? `${codes.length}` : `${shown.length} of ${codes.length}`) : "";
    for (const id of badIds) {
      const li = document.createElement("li");
      const row = document.createElement("div");
      row.className = "code-row bad";
      const who = document.createElement("span");
      who.className = "who";
      const t = document.createElement("span");
      t.className = "t";
      t.textContent = "Can't open this code";
      const u = document.createElement("span");
      u.className = "u";
      u.textContent = "It was made with another vault.";
      who.append(t, u);
      row.appendChild(who);
      li.append(row, actionButton("remove", id, "Remove this code"));
      el.list.appendChild(li);
    }
    for (const c of shown) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "code-row";
      b.dataset.account = c.account;
      const who = document.createElement("span");
      who.className = "who";
      const t = document.createElement("span");
      t.className = "t";
      const tt = document.createElement("span");
      tt.textContent = c.title;
      tt.style.cssText = "overflow:hidden;text-overflow:ellipsis";
      t.appendChild(tt);
      if (c.here) {
        const here = document.createElement("span");
        here.className = "here";
        here.textContent = "This site";
        t.appendChild(here);
      }
      const u = document.createElement("span");
      u.className = "u";
      u.textContent = c.username || c.hosts[0] || "";
      who.append(t, u);
      const val = document.createElement("span");
      val.className = "val";
      b.append(who, val);
      ring(b);
      b.addEventListener("click", () => copy(c, b));
      li.append(b, actionButton("seed", c.account, `Show the key for ${c.title}`), actionButton("remove", c.account, `Remove ${c.title}`));
      el.list.appendChild(li);
    }
    paint();
    if (!codes.length && !badIds.length) state("empty", TEXT.empty);
    else if (!shown.length) state("nomatch", `No codes match “${el.filter.value.trim().slice(0, 60)}”.`);
    else state("");
  }

  // Updates every row's code, seconds and ring; fetches again once a code has run out.
  function paint() {
    const now = Date.now();
    let expired = false;
    for (const b of el.list.querySelectorAll(".code-row")) {
      const c = codes.find((x) => x.account === b.dataset.account);
      if (!c) continue;
      const left = Math.max(0, Math.ceil((c.until - now) / 1000));
      if (left === 0) expired = true;
      b.querySelector(".val").textContent = left ? NP.groupCode(c.code) : "··· ···";
      b.querySelector(".ring b").textContent = left ? String(left) : "";
      b.querySelector(".ring .fg").setAttribute("stroke-dashoffset", String(CIRC * (1 - left / c.period)));
      b.dataset.low = left <= 5 ? "true" : "false";
      b.setAttribute("aria-label", `${c.title}${c.username ? `, ${c.username}` : ""}: code ${c.code.split("").join(" ")}, ${left} seconds left. Click to copy.`);
    }
    if (expired && Date.now() >= refetchAt) load(true);
  }

  async function copy(c, b) {
    if (Date.now() >= c.until) { say("That code just ran out. Copy the new one.", "err"); return; }
    try {
      await navigator.clipboard.writeText(c.code);
      say(`Code for ${c.title} copied.`, "ok");
      b.classList.add("done");
      setTimeout(() => b.classList.remove("done"), 1200);
    } catch {
      say("Couldn't copy the code. Try again.", "err");
    }
  }

  function load(quiet = false) {
    if (!enabled || fetching) return;
    fetching = true;
    refetchAt = Date.now() + 1500; // at most one fetch per rollover
    if (!quiet) { el.list.textContent = ""; el.count.textContent = ""; state("loading", "Loading your codes…"); }
    chrome.runtime.sendMessage({ type: "codes" }, (res) => {
      fetching = false;
      if (chrome.runtime.lastError || !res) { codes = []; render(); state("error", TEXT.app_not_running, "retry"); return; }
      if (!res.ok) {
        if (res.error === "codes_off") { setEnabled(false); return; }
        codes = []; badIds = []; el.list.textContent = ""; el.count.textContent = ""; el.filter.hidden = true;
        state("error", TEXT[res.error] || errText(res.error), res.error === "locked" ? "unlock" : "retry");
        return;
      }
      badIds = Array.isArray(res.bad) ? res.bad.filter((x) => typeof x === "string" && x.length <= 24).slice(0, 50) : [];
      const list = NP.validCodes(res.codes) || [];
      const now = Date.now();
      codes = list.map((c) => ({ ...c, until: now + c.remaining * 1000 }));
      host = typeof res.host === "string" ? res.host : "";
      render();
    });
  }

  function start() {
    stop();
    if (!enabled || viewEl.hidden) return;
    load();
    tick = setInterval(paint, 1000);
  }
  function stop() { clearInterval(tick); tick = 0; }

  function setEnabled(on) {
    enabled = on;
    el.on.checked = on;
    el.off.hidden = on;
    if (!on) { stop(); codes = []; badIds = []; closeBoxes(); el.list.textContent = ""; el.count.textContent = ""; el.filter.hidden = true; state(""); say(""); }
    else start();
  }

  el.enable.addEventListener("click", () => { chrome.storage.local.set({ codesOn: true }); setEnabled(true); });
  el.on.addEventListener("change", () => { chrome.storage.local.set({ codesOn: el.on.checked }); setEnabled(el.on.checked); });
  el.start.addEventListener("change", () => chrome.storage.local.set({ startTab: el.start.value === "codes" ? "codes" : "main" }));
  // "Scan QR": the app reads a 2-step QR code on the visible page. For a site with a saved login it is asked here
  // where the code goes, and the page is read again.
  const scan = (where) => {
    closeBoxes();
    el.scan.disabled = true;
    say("Looking for a QR code on this page…");
    chrome.runtime.sendMessage({ type: "scan", where }, (res) => {
      el.scan.disabled = false;
      const answer = chrome.runtime.lastError ? null : res;
      if (answer && answer.ok === true && answer.mode === "choose") {
        say("");
        el.where.hidden = false;
        el.whereHere.focus();
        return;
      }
      const r = NP.scanText(answer);
      if (r.ok) { say(r.text, "ok"); if (r.local) load(true); return; }
      say(r.text || TEXT[r.error] || TEXT.app_not_running, "err");
    });
  };
  if (el.scan) el.scan.addEventListener("click", () => scan("ask"));
  el.whereHere.addEventListener("click", () => scan("here"));
  el.whereVault.addEventListener("click", () => scan("vault"));

  // ---- add with a key, show a key, remove ----
  function closeBoxes() {
    el.form.hidden = true;
    el.where.hidden = true;
    el.add.setAttribute("aria-expanded", "false");
    el.seedBox.hidden = true;
    el.seedText.textContent = "";
    el.seedText.dataset.raw = "";
    el.key.value = "";
  }
  el.add.addEventListener("click", () => {
    const open = el.form.hidden;
    closeBoxes();
    say("");
    if (open) { el.form.hidden = false; el.add.setAttribute("aria-expanded", "true"); el.name.focus(); }
  });
  el.formCancel.addEventListener("click", () => { closeBoxes(); el.add.focus(); });
  el.form.addEventListener("submit", (e) => {
    e.preventDefault();
    const key = el.key.value.trim();
    if (!key) { el.key.focus(); return; }
    el.formSave.disabled = true;
    say("Adding the code…");
    chrome.runtime.sendMessage({
      type: "extAdd", name: el.name.value.trim(), seed: key,
      digits: Number(el.digits.value), period: Number(el.period.value) || 30, algo: el.algo.value,
    }, (res) => {
      el.formSave.disabled = false;
      if (chrome.runtime.lastError || !res) { say(TEXT.app_not_running, "err"); return; }
      if (res.ok === true) {
        closeBoxes();
        el.name.value = "";
        say(`Added ${typeof res.title === "string" && res.title ? res.title : "the code"}.`, "ok");
        load(true);
        return;
      }
      say(errText(res.error), "err");
    });
  });
  el.list.addEventListener("click", (e) => {
    const btn = e.target instanceof Element ? e.target.closest(".code-act") : null;
    if (!btn) return;
    const id = btn.dataset.id;
    if (btn.dataset.act === "remove") {
      chrome.runtime.sendMessage({ type: "extRemove", id }, () => { void chrome.runtime.lastError; say("Removed.", "ok"); load(true); });
      return;
    }
    chrome.runtime.sendMessage({ type: "extSeed", id }, (res) => {
      if (chrome.runtime.lastError || !res) { say(TEXT.app_not_running, "err"); return; }
      if (res.ok !== true) { say(errText(res.error), "err"); return; }
      const row = codes.find((c) => c.account === id);
      el.seedTitle.textContent = row ? `Key for ${row.title}` : "Key for this code";
      el.seedText.textContent = typeof res.seed === "string" ? res.seed.replace(/(.{4})/g, "$1 ").trim() : "";
      el.seedText.dataset.raw = typeof res.seed === "string" ? res.seed : "";
      el.form.hidden = true;
      el.seedBox.hidden = false;
      el.seedClose.focus();
    });
  });
  el.seedCopy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(el.seedText.dataset.raw || ""); say("Key copied. Clear your clipboard when you are done.", "ok"); }
    catch { say("Couldn't copy the key. Try again.", "err"); }
  });
  el.seedClose.addEventListener("click", () => { closeBoxes(); say(""); });
  el.filter.addEventListener("input", render);
  el.filter.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { const first = el.list.querySelector(".code-row"); if (first) { e.preventDefault(); first.click(); } }
    else if (e.key === "ArrowDown") { const first = el.list.querySelector(".code-row"); if (first) { e.preventDefault(); first.focus(); } }
  });
  el.list.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...el.list.querySelectorAll(".code-row")];
    const at = rows.indexOf(document.activeElement);
    if (at < 0) return;
    e.preventDefault();
    const to = at + (e.key === "ArrowDown" ? 1 : -1);
    if (to < 0) { if (!el.filter.hidden) el.filter.focus(); }
    else if (rows[to]) rows[to].focus();
  });
  el.action.addEventListener("click", () => {
    if (el.action.dataset.action !== "unlock") { load(); return; }
    state("loading", "Waiting for you to unlock Notiq…");
    chrome.runtime.sendMessage({ type: "unlock" }, (res) => {
      if (chrome.runtime.lastError || !res || !res.ok) { state("error", TEXT.locked, "unlock"); return; }
      load();
    });
  });

  // The tab shows and hides by its `hidden` attribute (popup.js switches views): run the clock only while it shows.
  new MutationObserver(() => (viewEl.hidden ? stop() : start())).observe(viewEl, { attributes: true, attributeFilter: ["hidden"] });

  chrome.storage.local.get(["codesOn", "startTab"], (s) => {
    const on = !!(s && s.codesOn === true);
    el.start.value = s && s.startTab === "codes" ? "codes" : "main";
    setEnabled(on);
    // Open on the Codes tab when that is the choice (and the tab is on).
    if (on && el.start.value === "codes" && typeof showView === "function") {
      showView("codes", { fromTab: true });
      const tab = $("tabCodes");
      if (tab) tab.focus();
    }
  });
})();
